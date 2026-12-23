import * as THREE from 'three/webgpu';
import { SPAWN_X, SPAWN_Z, SANCTUM_X, SANCTUM_Z, TERRAIN_CFG, REGIONS, SHELVES, CANYON, SPIRES, ARCHES, DUNES, CRATER } from './terrainMath.js';

// 5-Ring Nested GPU-Resident Clipmap 3D Volumetric Terrain Engine
// Runs WGSL Compute Passes (2D column prepass -> 3D SDF -> 2-pass thin-sheet pruner ->
// parallel bedrock grounding -> Surface Nets vertices -> quad emission -> clampIndirect)
// directly into Three.js StorageBufferAttributes + IndirectStorageBufferAttribute
// (ZERO CPU readback, 5 total drawIndirect calls out to ~17.8 km!).

const MAX_G = 192;
const MAX_GY = 124; // Ring 0 uses gy=124 -> 615 / 123 = 5.0m exact isotropic voxels matching CPU collision!
const LOCAL_Y_MIN = TERRAIN_CFG.LOCAL_Y_MIN;
const LOCAL_Y_SPAN = TERRAIN_CFG.LOCAL_Y_SPAN;

const RING_CONFIGS = [
  // g: voxels per side; each ring reaches g * voxelSize / 2 metres from the player
  { voxelSize: 5.0,   g: 128, gy: 124, maxVerts: 1_200_000, recenterStep: 80,   castShadow: true,  receiveShadow: true,  holeMargin: 0 },
  { voxelSize: 10.0,  g: 192, gy: 84, maxVerts: 2_800_000,  recenterStep: 240,  castShadow: true,  receiveShadow: true,  holeMargin: 20 },
  { voxelSize: 25.0,  g: 160, gy: 64, maxVerts: 2_800_000,  recenterStep: 600,  castShadow: true,  receiveShadow: true,  holeMargin: 50 },
  { voxelSize: 60.0,  g: 160, gy: 52, maxVerts: 3_000_000,  recenterStep: 1440, castShadow: false, receiveShadow: false, holeMargin: 120 },
  { voxelSize: 140.0, g: 128, gy: 52, maxVerts: 1_800_000,  recenterStep: 2240, castShadow: false, receiveShadow: false, holeMargin: 280 },
];

const COMPUTE_WGSL = /* wgsl */ `
struct Params {
  origin: vec4<f32>,   // originX, originZ, voxelSizeXZ, 0
  dims: vec4<u32>,     // GX, GY, GZ, maxVerts
};

struct ColData {
  a: vec4<f32>, // macroY, top of everything, karstFloor, inSanctum
  b: vec4<f32>, // shelves weight, height of this step, metres behind its edge, metres to the next
  c: vec4<f32>, // undercut, ramp, stack radius, stack top
  d: vec4<f32>, // canyon weight, base, rim, floor
  e: vec4<f32>, // canyon line, half, ledge, bridge
  f: vec4<f32>, // canyon rift, riftFloor, slot, slotFloor
  g: vec4<f32>, // spires weight, floor, canyon strataPhase, 0
  h: vec4<f32>, // nearest pillar: dist, radius, top, shelf
  i: vec4<f32>, // second nearest pillar
  j: vec4<f32>, // arches weight, floor, base, hall
  k: vec4<f32>, // fin dist, half, top, roof
  l: vec4<f32>, // opening across, wide, sill, height
  m: vec4<f32>, // dunes weight, sand, near the ring, 0
  n: vec4<f32>, // rock in the sand: dist, radius, top, shelf
  o: vec4<f32>, // crater weight, ground, crack distance, crack depth
  p: vec4<f32>, // rim: dist, radius, top, shelf
  q: vec4<f32>, // table rock: dist, ground, cap radius, height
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

// Same as regionTint in terrainMath.js
struct Regions { shelves: f32, warm: f32, spires: f32, arches: f32, dunes: f32, crater: f32 };
fn regionTint(x: f32, z: f32) -> Regions {
  let zw = z + fbm2(x * 0.0011 + 21.3, z * 0.0011 - 6.1, 3) * ${REGIONS.WANDER.toFixed(1)};
  let fade = ${REGIONS.FADE.toFixed(1)};
  let warmMin = ${REGIONS.WARM_MIN.toFixed(1)};
  let warmMax = ${REGIONS.WARM_MAX.toFixed(1)};
  let spiresMin = ${REGIONS.SPIRES_MIN.toFixed(1)};
  let archesMin = ${REGIONS.ARCHES_MIN.toFixed(1)};
  let dunesMin = ${REGIONS.DUNES_MIN.toFixed(1)};
  let pastWarmMin = smoothstep(warmMin - fade, warmMin + fade, zw);
  let pastSpires = smoothstep(spiresMin - fade, spiresMin + fade, zw);
  let pastArches = smoothstep(archesMin - fade, archesMin + fade, zw);
  let crater = 1.0 - smoothstep(${REGIONS.CRATER_REACH.toFixed(1)}, ${REGIONS.CRATER_REACH.toFixed(1)} + 400.0, length(vec2<f32>(x - (${SANCTUM_X.toFixed(1)}), z - (${SANCTUM_Z.toFixed(1)}))));
  let pastDunes = smoothstep(dunesMin - fade, dunesMin + fade, zw) * (1.0 - crater);
  let shelves = smoothstep(warmMax - fade, warmMax + fade, zw);
  return Regions(
    shelves,
    pastWarmMin * (1.0 - shelves),
    pastSpires * (1.0 - pastWarmMin),
    pastArches * (1.0 - pastSpires),
    pastDunes * (1.0 - pastArches),
    1.0 - pastDunes
  );
}

// Shelves region: same as shelfHeight, shelfColumn and shelfDensity in terrainMath.js
fn shelfHeight(x: f32, z: f32) -> f32 {
  let open = smoothstep(40.0, 240.0, length(vec2<f32>(x - (${SPAWN_X.toFixed(1)}), z - (${SPAWN_Z.toFixed(1)}))));
  let hills = fbm2(x * 0.0016 + 11.9, z * 0.0016 - 27.3, 3) * ${SHELVES.HILLS.toFixed(1)} + fbm2(x * 0.0058 - 3.7, z * 0.0058 + 18.2, 2) * 18.0;
  let valleyZ = ${SHELVES.VALLEY_Z.toFixed(1)} + fbm2(x * 0.0013 + 5.1, 9.7, 2) * 160.0;
  let height = getMacroElevation(x, z) + ${SHELVES.LEVEL.toFixed(1)} + hills * open + ${SHELVES.START_RISE.toFixed(1)} * (1.0 - open) - ${SHELVES.VALLEY_DEPTH.toFixed(1)} * (1.0 - smoothstep(20.0, 170.0, abs(z - valleyZ)));
  let terrace = 1.0 - smoothstep(42.0, 130.0, length(vec2<f32>(x - (${SHELVES.TERRACE_X.toFixed(1)}), z - (${SHELVES.TERRACE_Z.toFixed(1)}))));
  return mix(height, ${SHELVES.TERRACE_HEIGHT.toFixed(1)}, terrace);
}

fn shelfFlat(height: f32) -> f32 {
  return floor((height - ${SHELVES.FLAT_OFFSET.toFixed(1)}) / ${SHELVES.STEP.toFixed(1)}) * ${SHELVES.STEP.toFixed(1)} + ${SHELVES.FLAT_OFFSET.toFixed(1)};
}

fn stackCenter(cx: f32, cz: f32) -> vec2<f32> {
  return vec2<f32>(
    (cx + 0.5 + (hash2(vec2<f32>(cx + 9103.0, cz)) - 0.5) * 0.4) * ${SHELVES.STACK_CELL.toFixed(1)},
    (cz + 0.5 + (hash2(vec2<f32>(cx, cz + 9103.0)) - 0.5) * 0.4) * ${SHELVES.STACK_CELL.toFixed(1)}
  );
}

fn nearSlab(x: f32, z: f32) -> bool {
  return abs(x - (${SHELVES.SLAB_X.toFixed(1)})) < ${SHELVES.SLAB_LONG.toFixed(1)} + 30.0 && abs(z - (${SHELVES.SLAB_Z.toFixed(1)})) < ${SHELVES.SLAB_WIDE.toFixed(1)} + 30.0;
}

fn shelfColumn(x: f32, z: f32, macroY: f32, weight: f32, col: ptr<function, ColData>) -> f32 {
  let height = shelfHeight(x, z);
  let slope = clamp(length(vec2<f32>(shelfHeight(x + 10.0, z) - height, shelfHeight(x, z + 10.0) - height)) / 10.0, 0.04, 0.8);
  let level = shelfFlat(height);
  let wall = fbm2(x * 0.0062 + 44.7, z * 0.0062 + 3.4, 2);

  let cx = floor(x / ${SHELVES.STACK_CELL.toFixed(1)});
  let cz = floor(z / ${SHELVES.STACK_CELL.toFixed(1)});
  let at = stackCenter(cx, cz);
  var near = min(
    length(vec2<f32>(at.x - (${SPAWN_X.toFixed(1)}), (at.y - (${SPAWN_Z.toFixed(1)})) * 0.45)) - 40.0,
    length(vec2<f32>((at.x - (${SHELVES.SLAB_X.toFixed(1)})) * 0.4, at.y - (${SHELVES.SLAB_Z.toFixed(1)}))) - 40.0
  );
  ${SHELVES.TOWERS.map(([tx, tz]) => `near = min(near, length(at - vec2<f32>(${tx.toFixed(1)}, ${tz.toFixed(1)})));`).join('\n  ')}
  var stackRadius = 0.0;
  var stackTop = -999.0;
  if (hash2(vec2<f32>(cx, cz + 9203.0)) < 0.65 && near > 75.0 && length(vec2<f32>(x, z) - at) < 60.0) {
    stackRadius = 14.0 + 12.0 * hash2(vec2<f32>(cx + 9203.0, cz));
    stackTop = shelfFlat(shelfHeight(at.x, at.y)) - macroY + ${SHELVES.STACK_LAYER.toFixed(1)} * (1.0 + floor(hash2(vec2<f32>(cx + 9301.0, cz)) * 2.99));
  }
  (*col).b = vec4<f32>(weight, level - macroY, (height - level) / slope, (level + ${SHELVES.STEP.toFixed(1)} - height) / slope);
  (*col).c = vec4<f32>(${SHELVES.UNDERCUT.toFixed(1)} * smoothstep(0.0, 0.2, wall) * smoothstep(0.06, 0.14, slope), ${SHELVES.RAMP.toFixed(1)} * smoothstep(0.03, 0.18, -wall), stackRadius, stackTop);
  return max(level - macroY + ${SHELVES.STEP.toFixed(1)}, max(stackTop, select(0.0, ${SHELVES.SLAB_Y.toFixed(1)} + 110.0, nearSlab(x, z))));
}

fn shelfDensity(x: f32, y: f32, z: f32, col: ColData) -> f32 {
  let rough = noise3D(x * 0.03, y * 0.012, z * 0.03, ${(TERRAIN_CFG.SEED + 2203).toFixed(1)}) * 9.0 + noise3D(x * 0.07, y * 0.06, z * 0.07, ${(TERRAIN_CFG.SEED + 2309).toFixed(1)}) * 2.0;
  let up = y - col.b.y - rough * 0.1;
  let own = min(-up * 0.07, (col.b.z + rough * 0.6 - col.c.x * smoothstep(0.42, 0.62, -up / ${SHELVES.STEP.toFixed(1)})) * 0.06);
  let next = min((${SHELVES.STEP.toFixed(1)} - up) * 0.07, (col.c.y * (1.0 - up / ${SHELVES.STEP.toFixed(1)}) + rough * 0.6 - col.b.w) * 0.06);
  var d = max(max(own, next), (-${SHELVES.STEP.toFixed(1)} - up) * 0.07);

  if (col.c.z > 0.0) {
    let cx = floor(x / ${SHELVES.STACK_CELL.toFixed(1)});
    let cz = floor(z / ${SHELVES.STACK_CELL.toFixed(1)});
    let below = col.c.w - y;
    let layer = floor(below / ${SHELVES.STACK_LAYER.toFixed(1)});
    let shift = vec2<f32>(hash2(vec2<f32>(cx + layer * 31.0, cz + 9407.0)) - 0.5, hash2(vec2<f32>(cx + 9407.0, cz + layer * 31.0)) - 0.5) * 10.0;
    let neck = smoothstep(0.55, 0.8, below / ${SHELVES.STACK_LAYER.toFixed(1)} - layer);
    let radius = col.c.z * (0.75 + 0.45 * hash2(vec2<f32>(cx + layer * 31.0, cz + 9511.0))) + 3.0 - neck * 6.0;
    d = max(d, min((radius + rough * 0.4 - length(vec2<f32>(x, z) - stackCenter(cx, cz) - shift)) * 0.06, (below + rough * 0.1) * 0.07));
  }
  if (nearSlab(x, z)) {
    let rx = x - (${SHELVES.SLAB_X.toFixed(1)});
    let ry = y - ${SHELVES.SLAB_Y.toFixed(1)};
    let rz = z - (${SHELVES.SLAB_Z.toFixed(1)});
    let lean = vec2<f32>(cos(${SHELVES.SLAB_LEAN.toFixed(2)}), sin(${SHELVES.SLAB_LEAN.toFixed(2)}));
    let across = rx * lean.y + ry * lean.x;
    let slab = min(${SHELVES.SLAB_LONG.toFixed(1)} + rough * 1.5 - abs(rx * lean.x - ry * lean.y),
      min(${SHELVES.SLAB_WIDE.toFixed(1)} + rough - abs(rz), ${SHELVES.SLAB_THICK.toFixed(1)} + rough * 0.25 - abs(across)));
    let prop = min(15.0 + rough * 0.7 + max(0.0, -across - 20.0) * 0.12 - length(vec2<f32>(x - (${SHELVES.SLAB_PROP_X.toFixed(1)}), rz)), -across);
    d = max(d, max(slab, prop) * 0.06);
  }
  return clamp(d, -1.8, 2.5);
}

// Canyon region: same as canyonColumn, ledgeSetback and canyonDensity in terrainMath.js
fn canyonNoise(x: f32, z: f32) -> f32 { return fbm2(x * 0.0021 + 41.7, z * 0.0012 - 23.9, 2); }
fn slotNoise(x: f32, z: f32) -> f32 { return fbm2(x * 0.0016 + 8.8, z * 0.0027 + 71.3, 2); }
fn crossingNoise(x: f32, z: f32) -> f32 { return fbm2(x * 0.0006 - 7.7, z * 0.0016 + 52.1, 2); }
fn lineDistance(n: f32, nx: f32, nz: f32) -> f32 {
  return min(500.0, abs(n) / max(0.00025, length(vec2<f32>(nx - n, nz - n)) / 12.0));
}

fn canyonColumn(x: f32, z: f32, weight: f32, col: ptr<function, ColData>) {
  let base = ${CANYON.RIM.toFixed(1)} + fbm2(x * 0.0016 - 3.1, z * 0.0016 + 9.4, 2) * 24.0;
  let mesaNoise = fbm2(x * 0.0042 + 5.5, z * 0.0042 - 1.9, 2);
  let mesa = smoothstep(0.12, 0.17, mesaNoise) + smoothstep(0.27, 0.32, mesaNoise);
  let depth = ${CANYON.DEPTH_MIN.toFixed(1)} + ${CANYON.DEPTH_VAR.toFixed(1)} * smoothstep(-0.36, 0.02, fbm2(x * 0.0011 + 17.3, z * 0.0011 + 6.2, 2));
  let width = fbm2(x * 0.0024 - 12.4, z * 0.0024 + 31.8, 2);
  let riftZ = ${CANYON.RIFT_Z.toFixed(1)} + fbm2(x * 0.0005 + 12.2, 3.3, 2) * ${CANYON.RIFT_WANDER.toFixed(1)};
  let riftFade = 1.0 - smoothstep(${CANYON.RIFT_FADE_FROM.toFixed(1)}, ${CANYON.RIFT_FADE_TO.toFixed(1)}, abs(x));
  let gate = smoothstep(0.42, 0.55, noise2D(x * 0.0021 + 3.4, z * 0.0021 - 8.6));
  let slotDepth = 56.0 * smoothstep(0.38, 0.58, noise2D(x * 0.0019 - 5.7, z * 0.0019 + 44.1));
  (*col).d = vec4<f32>(weight, base, base + mesa * 28.0, base - depth);
  (*col).e = vec4<f32>(
    lineDistance(canyonNoise(x, z), canyonNoise(x + 12.0, z), canyonNoise(x, z + 12.0)),
    17.0 + width * 14.0,
    3.5 + 6.5 * smoothstep(-0.12, 0.1, fbm2(x * 0.0055 + 61.2, z * 0.0055 - 14.7, 2)),
    lineDistance(crossingNoise(x, z), crossingNoise(x + 12.0, z), crossingNoise(x, z + 12.0)) + (1.0 - gate) * 80.0
  );
  (*col).f = vec4<f32>(abs(z - riftZ), mix(${CANYON.RIFT_FLOOR.toFixed(1)}, base + 40.0, 1.0 - riftFade),
    lineDistance(slotNoise(x, z), slotNoise(x + 12.0, z), slotNoise(x, z + 12.0)), base - slotDepth);
}

fn ledgeSetback(y: f32) -> f32 {
  let q = (y + 400.0) / ${CANYON.LEDGE_HEIGHT.toFixed(1)};
  let level = floor(q);
  return level + smoothstep(0.85, 1.0, q - level);
}

fn canyonDensity(x: f32, y: f32, z: f32, col: ColData) -> f32 {
  let base = col.d.y;
  let cFloor = col.d.w;
  let line = col.e.x;
  let halfWidth = col.e.y;
  let ledge = col.e.z;
  let rift = col.f.x;
  let phase = col.g.z * 5.0;
  let rough = noise3D(x * 0.03, y * 0.006, z * 0.03, ${(TERRAIN_CFG.SEED + 1201).toFixed(1)}) * 9.0 + noise3D(x * 0.06, y * 0.05, z * 0.06, ${(TERRAIN_CFG.SEED + 1303).toFixed(1)}) * 2.4;
  let level = ledgeSetback(y + phase);

  var d = (col.d.z - y) * 0.07;

  let wall = line + rough - halfWidth - ledge * (level - ledgeSetback(cFloor + phase));
  let scree = cFloor + max(0.0, line - halfWidth * 0.35) * 0.45 + rough * 0.35;
  d = min(d, max(wall * 0.06, (scree - y) * 0.07));

  let slotWall = col.f.z + rough * 0.5 - 8.0 - ledge * 0.6 * (level - ledgeSetback(col.f.w + phase));
  d = min(d, max(slotWall * 0.06, (col.f.w + rough * 0.3 - y) * 0.07));

  let riftWall = rift + rough * 1.6 - ${CANYON.RIFT_HALF.toFixed(1)} - ledge * (level - ledgeSetback(${CANYON.RIFT_FLOOR.toFixed(1)} + phase));
  let riftScree = col.f.y + max(0.0, rift - 10.0) * 0.3 + rough * 0.6;
  d = min(d, max(riftWall * 0.06, (riftScree - y) * 0.07));

  let deck = min(min(base + 1.0 - y, 11.0 + rough * 0.4 - col.e.w), y - (base - 17.0 - max(0.0, line - 12.0) * 0.5));
  let riftDeck = min(
    min(base + 1.0 - y, ${CANYON.RIFT_BRIDGE_HALF.toFixed(1)} + rough * 0.5 - abs(x - ${CANYON.RIFT_BRIDGE_X.toFixed(1)})),
    y - (base - 30.0 - max(0.0, rift - 20.0) * 0.6)
  );
  d = max(d, max(deck, riftDeck) * 0.07);
  return clamp(d, -1.8, 2.5);
}

// Spires region: same as spireColumn, pillarDensity and spireDensity in terrainMath.js
fn pillarGap(p: vec4<f32>) -> f32 {
  return p.x - p.y - select(0.0, ${SPIRES.GIANT_SKIRT.toFixed(1)}, p.w > 6.0);
}

fn spireColumn(x: f32, z: f32, weight: f32, col: ptr<function, ColData>) -> f32 {
  let giantAt = vec2<f32>(${SPIRES.GIANT_X.toFixed(1)}, ${SPIRES.GIANT_Z.toFixed(1)});
  var a = vec4<f32>(length(vec2<f32>(x, z) - giantAt), ${SPIRES.GIANT_RADIUS.toFixed(1)}, ${SPIRES.GIANT_TOP.toFixed(1)}, ${SPIRES.GIANT_SHELF.toFixed(1)});
  var b = a;
  let cx = floor(x / ${SPIRES.CELL.toFixed(1)});
  let cz = floor(z / ${SPIRES.CELL.toFixed(1)});
  for (var k = 0; k < 9; k = k + 1) {
    let iz = cz + f32(k / 3 - 1);
    let ix = cx + f32(k % 3 - 1);
    if (hash2(vec2<f32>(ix + 4001.0, iz)) > noise2D(ix * 0.31 + 5.2, iz * 0.31 - 2.7) * 1.6) { continue; }
    let at = vec2<f32>(
      (ix + 0.5 + (hash2(vec2<f32>(ix + 1013.0, iz)) - 0.5) * 0.7) * ${SPIRES.CELL.toFixed(1)},
      (iz + 0.5 + (hash2(vec2<f32>(ix, iz + 1013.0)) - 0.5) * 0.7) * ${SPIRES.CELL.toFixed(1)}
    );
    if (length(at - giantAt) < ${SPIRES.GIANT_CLEAR.toFixed(1)}) { continue; }
    let size = hash2(vec2<f32>(ix + 2017.0, iz));
    let tall = clamp(noise2D(ix * 0.23 - 9.1, iz * 0.23 + 4.4) * 0.9 + 0.5, 0.0, 1.0);
    let p = vec4<f32>(
      length(vec2<f32>(x, z) - at),
      17.0 + 27.0 * size * size,
      ${SPIRES.TOP_MIN.toFixed(1)} + ${SPIRES.TOP_VAR.toFixed(1)} * (hash2(vec2<f32>(ix, iz + 2017.0)) * 0.4 + tall * 0.6) * (0.6 + 0.4 * size),
      select(1.5, 5.5, hash2(vec2<f32>(ix + 3019.0, iz)) > 0.35)
    );
    if (pillarGap(p) < pillarGap(a)) { b = a; a = p; } else if (pillarGap(p) < pillarGap(b)) { b = p; }
  }
  let gap = pillarGap(a);
  let mound = smoothstep(0.12, 0.3, fbm2(x * 0.017 + 7.3, z * 0.017 - 3.9, 2)) * 11.0;
  let scree = max(0.0, 34.0 - max(0.0, gap)) * 0.55;
  let level = ${SPIRES.FLOOR.toFixed(1)} + fbm2(x * 0.0024 + 14.6, z * 0.0024 + 2.2, 3) * 60.0;
  (*col).g = vec4<f32>(weight, level + mound + scree, max(level + 40.0, select(0.0, max(a.z, b.z), gap < 45.0)), 0.0);
  (*col).h = a;
  (*col).i = b;
  return level - 12.0;
}

fn pillarDensity(y: f32, p: vec4<f32>, rough: f32) -> f32 {
  let below = p.z - y;
  let q = (below + rough * 0.2) / select(${SPIRES.SHELF.toFixed(1)}, ${SPIRES.GIANT_STEP.toFixed(1)}, p.w > 6.0);
  let f = q - floor(q);
  let lean = select((f - 0.84) / 0.16, 1.0 - f / 0.84, f < 0.84);
  let taper = select(select(0.07, ${SPIRES.GIANT_TAPER.toFixed(2)}, p.w > 6.0), 0.1, p.w < 2.0);
  return min((p.y * (1.0 - 0.35 * exp(-max(0.0, below) / 14.0)) + below * taper + p.w * lean + rough - p.x) * 0.06, below * 0.07);
}

// Arches region: same as archColumn and archDensity in terrainMath.js
fn archColumn(x: f32, z: f32, weight: f32, col: ptr<function, ColData>) -> f32 {
  let pitch = ${ARCHES.PITCH.toFixed(1)};
  let u = x * 0.34 + z * 0.94 + fbm2(x * 0.0017 + 3.9, z * 0.0017 + 27.1, 2) * 130.0;
  let v = x * 0.94 - z * 0.34;
  let fin = floor(u / pitch);
  let dist = abs(u / pitch - fin - 0.5) * pitch;
  let fromGiant = length(vec2<f32>(x - (${ARCHES.GIANT_X.toFixed(1)}), z - (${ARCHES.GIANT_Z.toFixed(1)})));
  var clear = smoothstep(${ARCHES.GIANT_CLEAR.toFixed(1)}, ${ARCHES.GIANT_CLEAR.toFixed(1)} + 90.0, fromGiant);
  ${ARCHES.TOWERS.map(([tx, tz]) => `clear = min(clear, smoothstep(${ARCHES.TOWER_CLEAR.toFixed(1)}, ${ARCHES.TOWER_CLEAR.toFixed(1)} + 50.0, length(vec2<f32>(x - (${tx.toFixed(1)}), z - (${tz.toFixed(1)})))));`).join('\n  ')}

  let level = ${ARCHES.FLOOR.toFixed(1)} + fbm2(x * 0.0022 - 8.4, z * 0.0022 + 33.7, 3) * 50.0;
  let mound = smoothstep(0.1, 0.3, fbm2(x * 0.016 - 4.1, z * 0.016 + 12.6, 2)) * 12.0 * clear;

  let tall = noise2D(v * 0.0042 + fin * 7.31, fin * 3.17 + 0.5);
  var top = level + 45.0 + 210.0 * smoothstep(-0.5, 0.75, tall);
  let half = 15.0 + noise2D(v * 0.011 + 40.7, fin * 5.3 + 0.5) * 6.0 - (1.0 - clear) * 90.0;

  let hall = min(
    noise2D(x * 0.0031 + 61.3, z * 0.0031 - 17.9) + 0.02,
    0.42 - noise2D(x * 0.013 - 22.4, z * 0.013 + 9.6)
  ) * 90.0 - (1.0 - clear) * 200.0;
  let roof = level + ${ARCHES.ROOF.toFixed(1)} + noise2D(x * 0.002 + 5.5, z * 0.002 + 81.2) * 18.0;
  if (hall > -30.0) { top = max(top, roof + 58.0 * smoothstep(-30.0, 5.0, hall)); }

  let cell = floor(v / ${ARCHES.OPENING.toFixed(1)});
  let size = hash2(vec2<f32>(cell + 5003.0, fin));
  let wide = 24.0 + 26.0 * size;
  let center = (cell + 0.5 + (hash2(vec2<f32>(cell, fin + 5003.0)) - 0.5) * 0.3) * ${ARCHES.OPENING.toFixed(1)};
  let raised = select(0.0, 34.0, hash2(vec2<f32>(cell + 6007.0, fin)) > 0.75);
  let height = min(40.0 + 62.0 * size, top - 24.0 - level - raised);
  (*col).j = vec4<f32>(weight, level + mound, level, hall);
  (*col).k = vec4<f32>(dist, half, top, roof);
  (*col).l = vec4<f32>((v - center) / wide, wide, level + raised - 4.0, height);
  return max(top, select(0.0, level + ${ARCHES.GIANT_HEIGHT.toFixed(1)} + 45.0, fromGiant < ${ARCHES.GIANT_CLEAR.toFixed(1)}));
}

fn archDensity(x: f32, y: f32, z: f32, col: ColData) -> f32 {
  let rough = noise3D(x * 0.026, y * 0.009, z * 0.026, ${(TERRAIN_CFG.SEED + 1601).toFixed(1)}) * 11.0 + noise3D(x * 0.07, y * 0.06, z * 0.07, ${(TERRAIN_CFG.SEED + 1709).toFixed(1)}) * 2.0;
  let dist = col.k.x;
  let below = col.k.z - y;
  let q = (below + rough * 0.3) / ${ARCHES.SHELF.toFixed(1)};
  let f = q - floor(q);
  let lean = select((f - 0.84) / 0.16, 1.0 - f / 0.84, f < 0.84);
  var fin = min(col.k.y + lean * 5.0 + max(0.0, below) * 0.03 + rough * 0.7 - dist, below);
  if (col.l.w > 12.0) {
    let inside = 1.0 - length(vec2<f32>(col.l.x, max(0.0, y - col.l.z) / col.l.w));
    fin = min(fin, select(-inside * min(col.l.y, col.l.w) + rough * 0.3, 99.0, y < col.l.z));
  }
  let vault = col.k.w + 24.0 * smoothstep(12.0, 52.0, dist) + rough * 0.4;
  let roof = min(min(col.k.w + 56.0 + rough * 0.3 - y, y - vault), col.j.w + rough);
  var d = max((col.j.y + rough * 0.25 - y) * 0.07, max(fin, roof) * 0.06);

  let gx = x - (${ARCHES.GIANT_X.toFixed(1)});
  let gz = z - (${ARCHES.GIANT_Z.toFixed(1)});
  let giantHalf = ${ARCHES.GIANT_HALF.toFixed(1)};
  let giantHeight = ${ARCHES.GIANT_HEIGHT.toFixed(1)};
  if (abs(gz) < 60.0 && abs(gx) < giantHalf + 80.0) {
    let ring = length(vec2<f32>(gx / giantHalf, (y - col.j.z) / giantHeight));
    let high = clamp((y - col.j.z) / giantHeight, 0.0, 1.0);
    let off = abs(ring - 1.0) * mix(giantHalf, giantHeight, high);
    d = max(d, min(34.0 - 14.0 * high + rough * 0.6 - off, 27.0 - 8.0 * high + rough * 0.5 + lean * 3.0 - abs(gz)) * 0.06);
  }
  return clamp(d, -1.8, 2.5);
}

// Dunes region: same as duneSand, duneColumn and duneDensity in terrainMath.js
fn duneSand(x: f32, z: f32) -> f32 {
  let u = z * 0.97 + x * 0.24 + fbm2(x * 0.0021 - 14.2, z * 0.0021 + 6.6, 2) * 150.0;
  let q = u / ${DUNES.LENGTH.toFixed(1)};
  let t = q - floor(q);
  let crest = ${DUNES.CREST.toFixed(3)};
  let rise = t / crest;
  let fall = (1.0 - t) / (1.0 - crest);
  let ridge = select(fall * (0.6 + 0.4 * fall), rise * rise * (1.6 - 0.6 * rise), t < crest);
  var height = ${DUNES.HEIGHT.toFixed(1)} * (0.3 + 0.7 * smoothstep(-0.45, 0.35, noise2D(x * 0.0034 + 71.5, z * 0.0034 - 3.8)));
  ${DUNES.TOWERS.map(([tx, tz]) => `height *= smoothstep(20.0, 110.0, length(vec2<f32>(x - (${tx.toFixed(1)}), z - (${tz.toFixed(1)}))));`).join('\n  ')}
  height *= smoothstep(110.0, 330.0, length(vec2<f32>(x - (${DUNES.RING_X.toFixed(1)}), z - (${DUNES.RING_Z.toFixed(1)}))));
  return ${DUNES.LEVEL.toFixed(1)} + fbm2(x * 0.0015 + 19.4, z * 0.0015 - 44.3, 2) * 45.0 + ridge * height;
}

fn duneColumn(x: f32, z: f32, weight: f32, col: ptr<function, ColData>) -> f32 {
  let side = ${DUNES.ROCK_CELL.toFixed(1)};
  let cx = floor(x / side);
  let cz = floor(z / side);
  let size = hash2(vec2<f32>(cx + 7019.0, cz));
  let at = vec2<f32>(
    (cx + 0.5 + (hash2(vec2<f32>(cx + 7103.0, cz)) - 0.5) * 0.4) * side,
    (cz + 0.5 + (hash2(vec2<f32>(cx, cz + 7103.0)) - 0.5) * 0.4) * side
  );
  let ring = vec2<f32>(${DUNES.RING_X.toFixed(1)}, ${DUNES.RING_Z.toFixed(1)});
  var near = length(at - ring) - 200.0;
  ${DUNES.TOWERS.map(([tx, tz]) => `near = min(near, length(at - vec2<f32>(${tx.toFixed(1)}, ${tz.toFixed(1)})));`).join('\n  ')}
  let present = hash2(vec2<f32>(cx, cz + 7019.0)) < 0.5 && near > 130.0;
  let rock = vec4<f32>(
    select(9999.0, length(vec2<f32>(x, z) - at), present),
    16.0 + 34.0 * size,
    ${DUNES.LEVEL.toFixed(1)} + 45.0 + 60.0 * hash2(vec2<f32>(cx + 7207.0, cz)),
    5.5
  );
  let sand = duneSand(x, z) + max(0.0, 40.0 - max(0.0, rock.x - rock.y - 8.0)) * 0.3;
  let ringNear = length(vec2<f32>(x, z) - ring) < ${DUNES.RING_RADIUS.toFixed(1)} + 60.0;
  (*col).m = vec4<f32>(weight, sand, select(0.0, 1.0, ringNear), 0.0);
  (*col).n = rock;
  return max(sand, max(select(0.0, rock.z, rock.x < rock.y + 40.0), select(0.0, ${DUNES.LEVEL.toFixed(1)} + ${DUNES.RING_RADIUS.toFixed(1)} + 110.0, ringNear)));
}

fn duneDensity(x: f32, y: f32, z: f32, col: ColData) -> f32 {
  var d = (col.m.y - y) * 0.07;
  if (col.n.x > 100.0 && col.m.z < 0.5) { return clamp(d, -1.8, 2.5); }
  let rough = noise3D(x * 0.024, y * 0.011, z * 0.024, ${(TERRAIN_CFG.SEED + 1801).toFixed(1)}) * 12.0 + noise3D(x * 0.07, y * 0.06, z * 0.07, ${(TERRAIN_CFG.SEED + 1907).toFixed(1)}) * 2.0;
  d = max(d, pillarDensity(y, col.n, rough));
  if (col.m.z > 0.5) {
    let rx = x - (${DUNES.RING_X.toFixed(1)});
    let ry = y - (${DUNES.LEVEL.toFixed(1)}) - ${DUNES.RING_CENTER.toFixed(1)};
    let rz = z - (${DUNES.RING_Z.toFixed(1)});
    let lean = vec2<f32>(cos(${DUNES.RING_LEAN.toFixed(3)}), sin(${DUNES.RING_LEAN.toFixed(3)}));
    let up = ry * lean.x - rz * lean.y;
    let off = ry * lean.y + rz * lean.x;
    d = max(d, (${DUNES.RING_HALF.toFixed(1)} + rough * 0.5 - length(vec2<f32>(length(vec2<f32>(rx, up)) - ${DUNES.RING_RADIUS.toFixed(1)}, off * 0.8))) * 0.06);
  }
  return clamp(d, -1.8, 2.5);
}

// Crater region: same as craterGround, craterColumn and craterDensity in terrainMath.js
fn crackNoise(x: f32, z: f32) -> f32 { return fbm2(x * 0.0034 + 27.4, z * 0.0034 + 88.2, 2); }

// ground, distance outside the rim, distance from the Sanctum
fn craterGround(x: f32, z: f32, macroY: f32) -> vec3<f32> {
  let r = max(1.0, length(vec2<f32>(x - (${SANCTUM_X.toFixed(1)}), z - (${SANCTUM_Z.toFixed(1)}))));
  let a = (x - (${SANCTUM_X.toFixed(1)})) / r;
  let b = (z - (${SANCTUM_Z.toFixed(1)})) / r;
  let out = r - ${CRATER.RIM.toFixed(1)} - noise2D(a * 2.1 + 3.3, b * 2.1 - 7.7) * 130.0;
  let plain = 8.0 + ${CRATER.BOWL.toFixed(1)} * smoothstep(240.0, 1300.0, r) - (${CRATER.BOWL.toFixed(1)} + 55.0) * smoothstep(0.0, 420.0, out)
    + fbm2(x * 0.004 + 33.1, z * 0.004 - 12.8, 2) * 22.0 * smoothstep(260.0, 520.0, r);
  let q = (macroY + plain) / ${CRATER.TERRACE.toFixed(1)};
  let level = floor(q);
  let step = (level + smoothstep(0.86, 1.0, q - level)) * ${CRATER.TERRACE.toFixed(1)} - macroY;
  let terraced = smoothstep(250.0, 360.0, r) * (1.0 - smoothstep(-20.0, 120.0, out));
  return vec3<f32>(mix(plain, step, terraced), out, r);
}

fn craterColumn(x: f32, z: f32, macroY: f32, weight: f32, col: ptr<function, ColData>) -> f32 {
  let here = craterGround(x, z, macroY);
  let ground = here.x;
  let out = here.y;
  let r = here.z;
  let a = (x - (${SANCTUM_X.toFixed(1)})) / r;
  let b = (z - (${SANCTUM_Z.toFixed(1)})) / r;
  var clear = 1.0;
    ${CRATER.TOWERS.map(([tx, tz]) => `clear = min(clear, smoothstep(30.0, 70.0, length(vec2<f32>(x - (${tx.toFixed(1)}), z - (${tz.toFixed(1)})))));`).join('\n    ')}

  var gap = 0.0;
  ${CRATER.GAPS.map(([ga, gb, half]) => `gap = max(gap, 1.0 - smoothstep(${half.toFixed(1)}, ${(half + 60).toFixed(1)}, length(vec2<f32>(a - (${ga.toFixed(7)}), b - (${gb.toFixed(7)}))) * ${CRATER.RIM.toFixed(1)}));`).join('\n  ')}
  let rim = vec4<f32>(
    abs(out),
    ${CRATER.RIM_HALF.toFixed(1)} + noise2D(a * 14.0 - 6.1, b * 14.0 + 9.9) * 9.0 - gap * 110.0,
    ${CRATER.BOWL.toFixed(1)} + ${CRATER.RIM_HEIGHT.toFixed(1)} + ${CRATER.RIM_VAR.toFixed(1)} * noise2D(a * 9.0 + 41.2, b * 9.0 - 5.3),
    5.5
  );

  let depth = ${CRATER.CRACK_DEPTH.toFixed(1)} * smoothstep(300.0, 420.0, r) * (1.0 - smoothstep(-190.0, -110.0, out)) * clear;
  var crack = 500.0;
  if (depth > 0.5) {
    let n = crackNoise(x, z);
    let slope = length(vec2<f32>(crackNoise(x + 12.0, z) - n, crackNoise(x, z + 12.0) - n)) / 12.0;
    crack = min(500.0, abs(n) / max(0.00025, slope));
  }

  let side = ${CRATER.TABLE_CELL.toFixed(1)};
  let cx = floor(x / side);
  let cz = floor(z / side);
  let at = vec2<f32>(
    (cx + 0.5 + (hash2(vec2<f32>(cx + 8101.0, cz)) - 0.5) * 0.3) * side,
    (cz + 0.5 + (hash2(vec2<f32>(cx, cz + 8101.0)) - 0.5) * 0.3) * side
  );
  let size = hash2(vec2<f32>(cx + 8209.0, cz));
  var table = 9999.0;
  var tableGround = 0.0;
  if (hash2(vec2<f32>(cx, cz + 8209.0)) < 0.7 && length(vec2<f32>(x, z) - at) < 60.0) {
    let tableMacro = getMacroElevation(at.x, at.y);
    let there = craterGround(at.x, at.y, tableMacro);
    var free = abs(there.y) > 85.0 && there.z > 330.0;
    ${CRATER.TOWERS.map(([tx, tz]) => `free = free && length(at - vec2<f32>(${tx.toFixed(1)}, ${tz.toFixed(1)})) > 75.0;`).join('\n    ')}
    if (free) {
      table = length(vec2<f32>(x, z) - at);
      tableGround = there.x + tableMacro - macroY;
    }
  }
  var cap = 19.0 + 17.0 * size;
  var tall = 26.0 + 24.0 * hash2(vec2<f32>(cx, cz + 8311.0));
  ${CRATER.COVERS.map(([tx, tz]) => `{
    let dist = length(vec2<f32>(x - (${tx.toFixed(1)}), z - (${tz.toFixed(1)})));
    if (dist < 60.0 && dist < table) {
      let coverMacro = getMacroElevation(${tx.toFixed(1)}, ${tz.toFixed(1)});
      table = dist;
      tableGround = craterGround(${tx.toFixed(1)}, ${tz.toFixed(1)}, coverMacro).x + coverMacro - macroY;
      cap = ${CRATER.COVER_CAP.toFixed(1)};
      tall = ${CRATER.COVER_TALL.toFixed(1)};
    }
  }`).join('\n  ')}
  (*col).o = vec4<f32>(weight, ground, crack, depth);
  (*col).p = rim;
  (*col).q = vec4<f32>(table, tableGround, cap, tall);
  return max(ground, max(select(0.0, rim.z, rim.x < 70.0), select(0.0, tableGround + 60.0, table < 60.0)));
}

fn craterDensity(x: f32, y: f32, z: f32, col: ColData) -> f32 {
  let rough = noise3D(x * 0.025, y * 0.012, z * 0.025, ${(TERRAIN_CFG.SEED + 2003).toFixed(1)}) * 11.0 + noise3D(x * 0.07, y * 0.06, z * 0.07, ${(TERRAIN_CFG.SEED + 2111).toFixed(1)}) * 2.0;
  let ground = col.o.y;
  var d = (ground + rough * 0.12 - y) * 0.07;
  d = min(d, max((col.o.z + rough * 0.4 - ${CRATER.CRACK_HALF.toFixed(1)}) * 0.06, (ground - col.o.w + rough * 0.12 - y) * 0.07));
  if (col.p.x < 80.0) { d = max(d, pillarDensity(y, col.p, rough)); }
  let table = col.q.x;
  if (table < 60.0) {
    let up = y - col.q.y;
    let stem = min(11.0 + rough * 0.25 + max(0.0, 8.0 - up) * 0.5 - table, col.q.w - 8.0 - up);
    let cap = min(min(col.q.z + rough * 0.6 - table, col.q.w + rough * 0.2 - up), up - col.q.w + 25.0 - table * 0.24);
    d = max(d, max(stem * 0.06, cap * 0.07));
  }
  return clamp(d, -1.8, 2.5);
}

fn spireDensity(x: f32, y: f32, z: f32, col: ColData) -> f32 {
  let rough = noise3D(x * 0.024, y * 0.008, z * 0.024, ${(TERRAIN_CFG.SEED + 1409).toFixed(1)}) * 14.0 + noise3D(x * 0.07, y * 0.06, z * 0.07, ${(TERRAIN_CFG.SEED + 1511).toFixed(1)}) * 2.0;
  let d = max((col.g.y + rough * 0.25 - y) * 0.07, max(pillarDensity(y, col.h, rough), pillarDensity(y, col.i, rough)));
  return clamp(d, -1.8, 2.5);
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

  let cIdx = gid.y * gx + gid.x;
  var col: ColData;
  let macroY = getMacroElevation(wx, wz);
  if (length(vec2<f32>(wx - (${SANCTUM_X.toFixed(1)}), wz - (${SANCTUM_Z.toFixed(1)}))) < 190.0) {
    col.a = vec4<f32>(macroY, 30.0, 0.0, 1.0);
    cols[cIdx] = col;
    return;
  }

  let region = regionTint(wx, wz);
  var top = -999.0;
  var bedrock = 0.0;
  if (region.shelves > 0.001) {
    top = max(top, shelfColumn(wx, wz, macroY, region.shelves, &col));
    bedrock += (col.b.y - ${SHELVES.STEP.toFixed(1)} - 12.0) * region.shelves;
  }
  var strataPhase = 0.0;
  if (region.warm > 0.001) {
    canyonColumn(wx, wz, region.warm, &col);
    strataPhase = fbm3(wx * 0.005, 0.0, wz * 0.005, ${(TERRAIN_CFG.SEED + 51).toFixed(1)}) * 1.2;
    top = max(top, col.d.z);
    let riftNear = 1.0 - smoothstep(180.0, 420.0, col.f.x);
    bedrock += (mix(col.d.w, min(col.d.w, col.f.y), riftNear) - 12.0) * region.warm;
  }
  if (region.spires > 0.001) {
    bedrock += spireColumn(wx, wz, region.spires, &col) * region.spires;
    top = max(top, col.g.z);
  }
  if (region.arches > 0.001) {
    top = max(top, archColumn(wx, wz, region.arches, &col));
    bedrock += (col.j.z - 12.0) * region.arches;
  }
  if (region.dunes > 0.001) {
    top = max(top, duneColumn(wx, wz, region.dunes, &col));
    bedrock += (col.m.y - 14.0) * region.dunes;
  }
  if (region.crater > 0.001) {
    top = max(top, craterColumn(wx, wz, macroY, region.crater, &col));
    bedrock += (col.o.y - col.o.w - 12.0) * region.crater;
  }
  col.g.z = strataPhase;
  col.a = vec4<f32>(macroY, top, max(-155.0, bedrock), 0.0);
  cols[cIdx] = col;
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
  let localYStep = ${LOCAL_Y_SPAN.toFixed(1)} / f32(gy - 1u);
  let localY = ${LOCAL_Y_MIN.toFixed(1)} + f32(gid.y) * localYStep;

  let idx = (gid.z * gy + gid.y) * gx + gid.x;
  if (col.a.w > 0.5) {
    densityA[idx] = (10.0 - localY) * 0.15;
    return;
  }
  if (localY <= karstFloor - ${TERRAIN_CFG.FLOOR_CUTOFF.toFixed(1)}) { densityA[idx] = 2.5; return; }
  if (localY >= col.a.y + ${TERRAIN_CFG.CEIL_CUTOFF.toFixed(1)}) { densityA[idx] = -1.8; return; }

  let x = params.origin.x + f32(gid.x) * params.origin.z;
  let z = params.origin.y + f32(gid.z) * params.origin.z;

  var d = 0.0;
  if (col.b.x > 0.001) { d += shelfDensity(x, localY, z, col) * col.b.x; }
  if (col.d.x > 0.001) { d += canyonDensity(x, localY, z, col) * col.d.x; }
  if (col.g.x > 0.001) { d += spireDensity(x, localY, z, col) * col.g.x; }
  if (col.j.x > 0.001) { d += archDensity(x, localY, z, col) * col.j.x; }
  if (col.m.x > 0.001) { d += duneDensity(x, localY, z, col) * col.m.x; }
  if (col.o.x > 0.001) { d += craterDensity(x, localY, z, col) * col.o.x; }
  densityA[idx] = max(d, (karstFloor - localY) * 0.32);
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

// Same as the sand part of softGround in terrainMath.js
fn isSand(p: vec3<f32>, dunes: f32) -> bool {
  if (dunes <= 0.55) { return false; }
  var col: ColData;
  duneColumn(p.x, p.z, dunes, &col);
  return p.y - getMacroElevation(p.x, p.z) < col.m.y + ${DUNES.SAND_DEPTH.toFixed(1)};
}

// w: -1 for sand, else 1
fn shadeColor(a: vec3<f32>, b: vec3<f32>, c: vec3<f32>, smoothN: vec3<f32>) -> vec4<f32> {
  // Mostly the smooth normal: facets alone turn the steps of the 5m grid into rows of coloured tiles
  let n = normalize(normalize(cross(b - a, c - a)) * 0.35 + smoothN);
  let mid = (a + b + c) / 3.0;
  let yNorm = clamp(mid.y / 950.0, 0.0, 1.0);
  let strata = 0.88 + 0.14 * sin(mid.y * 0.18);
  let region = regionTint(mid.x, mid.z);
  let sandy = isSand(mid, region.dunes);

  // Linear RGB
  let cFloor = vec3<f32>(0.141, 0.162, 0.205);
  let cWall  = vec3<f32>(0.056, 0.065, 0.090);
  let cUnder = vec3<f32>(0.036, 0.042, 0.062);
  let cWarm  = vec3<f32>(0.254, 0.105, 0.054);
  let cDeep  = vec3<f32>(0.016, 0.026, 0.039);

  var top = mix(cDeep, cFloor, min(1.0, yNorm * 1.1 + 0.3));
  // Canyon country: red rock with pale layers
  let layer = mid.y * 0.045 + noise2D(mid.x * 0.004, mid.z * 0.004) * 2.0;
  let pale = smoothstep(0.55, 0.7, noise2D(layer, 3.5)) * smoothstep(0.0, 0.2, 0.9 - n.y);
  let rock = mix(cWarm, vec3<f32>(0.42, 0.22, 0.12), pale * 0.7);
  top = mix(top, rock, 0.8 * region.warm);
  // The spires are pale limestone, darker in bands
  let bone = vec3<f32>(0.40, 0.31, 0.20) * (1.0 - 0.45 * smoothstep(0.5, 0.75, noise2D(mid.y * 0.07, 8.5)) * smoothstep(0.0, 0.2, 0.9 - n.y));
  top = mix(top, bone * 0.8, 0.8 * region.spires);
  // The arches are golden sandstone, streaked by water down the walls
  let streak = smoothstep(0.1, 0.6, noise2D((mid.x + mid.z) * 0.11, mid.y * 0.008)) * smoothstep(0.0, 0.3, 0.75 - abs(n.y));
  let gold = mix(vec3<f32>(0.44, 0.215, 0.105), vec3<f32>(0.15, 0.062, 0.04), streak * 0.6) * (0.9 + 0.14 * sin(mid.y * 0.31));
  top = mix(top, gold * 0.85, 0.8 * region.arches);
  // Pale sand, dark rock
  let islands = vec3<f32>(0.105, 0.082, 0.085) * strata;
  top = mix(top, select(islands * 1.3, vec3<f32>(0.46, 0.40, 0.335), sandy), 0.88 * region.dunes);
  // Black basalt with grey dust on the flats
  let basalt = vec3<f32>(0.058, 0.052, 0.064) * strata;
  top = mix(top, vec3<f32>(0.135, 0.125, 0.14), 0.85 * region.crater);
  var wall = mix(cDeep, cWall, min(1.0, yNorm + 0.25)) * strata;
  wall = mix(wall, rock * strata, 0.75 * region.warm);
  wall = mix(wall, bone * strata, 0.75 * region.spires);
  wall = mix(wall, gold, 0.75 * region.arches);
  wall = mix(wall, islands, 0.8 * region.dunes);
  wall = mix(wall, basalt, 0.85 * region.crater);
  let under = mix(mix(cUnder, cWarm, 0.35 * region.warm), gold * 0.6, 0.6 * region.arches);

  if (sandy) { return vec4<f32>(top, -1.0); }
  let col = mix(under, wall, smoothstep(-0.65, -0.05, n.y));
  return vec4<f32>(mix(col, top, smoothstep(0.22, 0.88, n.y)), 1.0);
}

// cell: the grid cell the quad came from, so that the vertex shader can drop what a finer ring covers
fn emitQuad(va: vec4<f32>, vb: vec4<f32>, vc: vec4<f32>, vd: vec4<f32>, flip: bool, cell: f32) {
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
  // Negative for sand, which has its own close-up detail (terrainMaterial.js)
  let s1 = shadeColor(p0, p1, p2, (n0 + n1 + n2) / 3.0);
  let s2 = shadeColor(p0, p4, p3, (n0 + n4 + n3) / 3.0);
  let c1 = packColor(s1.xyz) * s1.w;
  let c2 = packColor(s2.xyz) * s2.w;

  outPos[base + 0u] = vec4<f32>(p0, cell); outCol[base + 0u] = vec4<f32>(c1, n0);
  outPos[base + 1u] = vec4<f32>(p1, cell); outCol[base + 1u] = vec4<f32>(c1, n1);
  outPos[base + 2u] = vec4<f32>(p2, cell); outCol[base + 2u] = vec4<f32>(c1, n2);
  outPos[base + 3u] = vec4<f32>(p0, cell); outCol[base + 3u] = vec4<f32>(c2, n0);
  outPos[base + 4u] = vec4<f32>(p4, cell); outCol[base + 4u] = vec4<f32>(c2, n4);
  outPos[base + 5u] = vec4<f32>(p3, cell); outCol[base + 5u] = vec4<f32>(c2, n3);
}

// Pass 4: Emit Quads directly into Three.js StorageBufferAttributes
@compute @workgroup_size(4, 4, 4)
fn emitQuads(@builtin(global_invocation_id) gid: vec3<u32>) {
  let gx = params.dims.x;
  let gy = params.dims.y;
  let gz = params.dims.z;
  if (gid.x < 1u || gid.y < 1u || gid.z < 1u || gid.x >= gx - 1u || gid.y >= gy - 1u || gid.z >= gz - 1u) {
    return;
  }

  let cell = f32(gid.x * 256u + gid.z);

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
      !solid0, cell
    );
  }
  if (solid0 != (densityB[gIdx + sy] > 0.0)) {
    emitQuad(
      cellVerts[(iz - 1u) * sz + iy * sy + (ix - 1u)],
      cellVerts[iz * sz + iy * sy + (ix - 1u)],
      cellVerts[iz * sz + iy * sy + ix],
      cellVerts[(iz - 1u) * sz + iy * sy + ix],
      !solid0, cell
    );
  }
  if (solid0 != (densityB[gIdx + sz] > 0.0)) {
    emitQuad(
      cellVerts[iz * sz + (iy - 1u) * sy + (ix - 1u)],
      cellVerts[iz * sz + (iy - 1u) * sy + ix],
      cellVerts[iz * sz + iy * sy + ix],
      cellVerts[iz * sz + iy * sy + (ix - 1u)],
      !solid0, cell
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

    const totalCols = MAX_G * MAX_G;
    const totalVoxels = totalCols * MAX_GY;

    // Shared scratch GPU buffers (reused across all clipmap rings, ~130 MB)
    this.paramsBuf = this.device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.colsBuf = this.device.createBuffer({ size: totalCols * 272, usage: GPUBufferUsage.STORAGE });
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

    // Create the GPU-resident Clipmap Ring meshes using Three.js StorageBufferAttribute + IndirectStorageBufferAttribute
    this.version = 0;
    this.rings = RING_CONFIGS.map((cfg, ringIdx) => {
      const posAttr = new THREE.StorageBufferAttribute(cfg.maxVerts, 4);
      const colAttr = new THREE.StorageBufferAttribute(cfg.maxVerts, 4);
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
      geo.setAttribute('gridCell', posAttr); // Same buffer; its w holds the cell (see emitQuad)
      geo.setIndirect(indAttr);

      const mesh = new THREE.Mesh(geo, material);
      mesh.castShadow = cfg.castShadow;
      mesh.receiveShadow = cfg.receiveShadow;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.userData.hole = new THREE.Vector4(1, 0, 1, 0);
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
    this._pData = new ArrayBuffer(48);
    this._f32 = new Float32Array(this._pData);
    this._u32 = new Uint32Array(this._pData);
    this._zeroIndirect = new Uint32Array([0, 1, 0, 0]);
  }

  // Rebuilding a ring takes the GPU tens of milliseconds, so it is cut into steps that run one per frame. Only the
  // last step writes what is drawn; until then the old mesh stays. The rings share their scratch buffers, so one
  // ring is rebuilt at a time.
  *_rebuild(ring, centerX, centerZ) {
    const { voxelSize, g, gy, maxVerts } = ring.cfg;
    // Align originX / originZ to exact voxelSize multiples so Ring 0 shares the exact 5m XZ lattice with CPU collision!
    const originX = centerX - (g / 2) * voxelSize;
    const originZ = centerZ - (g / 2) * voxelSize;

    const f32 = this._f32;
    const u32 = this._u32;
    f32[0] = originX;
    f32[1] = originZ;
    f32[2] = voxelSize;
    f32[3] = 0;
    u32[4] = g; u32[5] = gy; u32[6] = g; u32[7] = maxVerts;
    this.device.queue.writeBuffer(this.paramsBuf, 0, this._pData);

    const cells = [Math.ceil(g / 4), Math.ceil(gy / 4), Math.ceil(g / 4)];
    const columns = [Math.ceil(g / 8), Math.ceil(g / 8), 1];

    // 1. 2D column prepass, then the 3D density
    this._run(ring, [[this.pipeColumns, columns], [this.pipeDensity, cells]]);
    yield;

    // 2. Thin-sheet and spike pruner on Ring 0 only (coarse rings would lose real ridges and bridges to it), then
    // grounding, which removes floating rock. Ring 0 must reach everything the CPU flood fill reaches: 64 passes
    // visibly left mismatches, more than 128 changed nothing (npm run verify -- survey).
    const first = ring.index === 0 ? [[this.pipePruneAB, cells], [this.pipePruneBA, cells]] : [];
    first.push([this.pipeSeedGnd, columns]);
    // Small batches: 32 passes at once took 13 ms of GPU time, enough to drop frames while walking
    const batches = ring.index === 0 ? 16 : 8;
    const passes = ring.index === 0 ? 8 : 4;
    for (let b = 0; b < batches; b++) {
      this._run(ring, [...(b === 0 ? first : []), ...Array(passes).fill([this.pipeSprdGnd, columns])]);
      yield;
    }

    // 3. Surface Nets vertices
    const inner = [Math.ceil((g - 1) / 4), Math.ceil((gy - 1) / 4), Math.ceil((g - 1) / 4)];
    this._run(ring, [[this.pipeMaskGnd, cells], [this.pipeVerts, inner]]);
    yield;

    // 4. Quads: replaces the mesh
    this.device.queue.writeBuffer(ring.indGpuBuf, 0, this._zeroIndirect);
    this._run(ring, [[this.pipeQuads, cells], [this.pipeClamp, [1, 1, 1]]]);
    ring.centerX = centerX;
    ring.centerZ = centerZ;
    ring.minX = originX;
    ring.maxX = originX + (g - 1) * voxelSize;
    ring.minZ = originZ;
    ring.maxZ = originZ + (g - 1) * voxelSize;
    this._updateHole(ring.index);
    this._updateHole(ring.index + 1);
    this.version++; // Shadow maps drawn before this are out of date
  }

  _run(ring, steps) {
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setBindGroup(0, ring.bindGroup);
    for (const [pipeline, size] of steps) {
      pass.setPipeline(pipeline);
      pass.dispatchWorkgroups(...size);
    }
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }

  // The cells of a ring that the next finer ring draws instead: min x, max x, min z, max z
  _updateHole(index) {
    const ring = this.rings[index], inner = this.rings[index - 1];
    if (!ring || !inner || Number.isNaN(ring.centerX) || Number.isNaN(inner.centerX)) return;
    const { voxelSize, holeMargin } = ring.cfg;
    ring.mesh.userData.hole.set(
      (inner.minX + holeMargin - ring.minX) / voxelSize, (inner.maxX - holeMargin - ring.minX) / voxelSize,
      (inner.minZ + holeMargin - ring.minZ) / voxelSize, (inner.maxZ - holeMargin - ring.minZ) / voxelSize
    );
  }

  update(playerX, playerZ) {
    const wanted = this.rings.map((ring) => {
      const step = ring.cfg.recenterStep;
      const x = Math.round(playerX / step) * step, z = Math.round(playerZ / step) * step;
      const off = Math.max(Math.abs(x - ring.centerX), Math.abs(z - ring.centerZ)) / step;
      return { ring, x, z, off: Number.isNaN(off) ? Infinity : off };
    });

    // After a jump (start, load, debug spawn) the view must be right at once
    if (wanted.some((w) => w.off > 1.5)) {
      this._job = null;
      for (const w of wanted) if (w.off > 0) for (const _ of this._rebuild(w.ring, w.x, w.z)); // eslint-disable-line no-unused-vars
      return;
    }

    if (!this._job) {
      const next = wanted.find((w) => w.off > 0);
      if (next) this._job = this._rebuild(next.ring, next.x, next.z);
    }
    if (this._job?.next().done) this._job = null;
  }
}
