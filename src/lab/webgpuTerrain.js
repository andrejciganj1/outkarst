// OUTKARST — Native WebGPU Compute Shader 3D Volumetric Terrain Prototype
// Runs 3D SDF density evaluation + terrain-following Naive Surface Nets meshing
// 100% on the GPU via WGSL compute shaders + drawIndirect (zero CPU readback!).

const GX = 192;
const GY = 64;
const GZ = 192;
const MAX_VERTS = 2_400_000; // 2.4M verts * 32 bytes = 76.8 MB (well within 128 MB WebGPU limit)

const COMPUTE_WGSL = /* wgsl */ `
struct Params {
  origin: vec4<f32>,    // x, localYMin, z, voxelSizeXZ
  dims: vec4<u32>,      // GX, GY, GZ, maxVerts
  tunables: vec4<f32>,  // localYStep, verticality, openBasins, midRelief
  tunables2: vec4<f32>, // karstDepthVar, ruggedVar, 0, 0
};

struct Vertex {
  pos: vec4<f32>, // xyz, w = localY
  col: vec4<f32>, // rgb, a = 1
};

struct DrawIndirect {
  vertexCount: atomic<u32>,
  instanceCount: u32,
  firstVertex: u32,
  firstInstance: u32,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> density: array<f32>;
@group(0) @binding(2) var<storage, read_write> cellVerts: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> outVerts: array<Vertex>;
@group(0) @binding(4) var<storage, read_write> indirect: DrawIndirect;

fn hash2(p: vec2<f32>) -> f32 {
  let n = sin(p.x * 127.1 + p.y * 311.7) * 43758.5453123;
  return fract(n);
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
  let n = sin(p.x * 127.1 + p.y * 311.7 + p.z * 74.7 + seed * 19.19) * 43758.5453123;
  return fract(n);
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
  let rSanctum = length(vec2<f32>(x, z + 9500.0));
  let continent = fbm2(x * 0.00014 + 3.1, z * 0.00014 - 1.7, 3);
  let ridges = abs(fbm2(x * 0.00024 - 5.2, z * 0.00024 + 4.4, 2));
  let plates = fbm2(x * 0.00038 + 9.8, z * 0.00038 + 2.1, 2);

  var macroY = 380.0 + continent * 340.0 + ridges * 240.0 + plates * 130.0;

  let dSpawn = length(vec2<f32>(x, z - 10500.0));
  let spawnBlend = 1.0 - smoothstep(260.0, 1350.0, dSpawn);
  macroY = mix(macroY, 780.0, spawnBlend);

  let sanctumBlend = smoothstep(420.0, 2600.0, rSanctum);
  macroY = mix(20.0, macroY, sanctumBlend);

  return max(10.0, macroY);
}

// Layer 2: Mid-Scale Massif / Verticality Envelope (~350m-1.4km scale)
// Sits between the km-scale continent (Layer 1) and the small-scale 3D karst (Layer 3),
// varying local ceiling height wildly from ~55m low passes up to ~420m jagged peaks & ridges!
fn getMidScaleCeiling(x: f32, z: f32, proximityCalm: f32) -> f32 {
  let midRelief = params.tunables.w;
  // Ridged multifractal massifs (sharp alpine/karst spines)
  let ridge1 = 1.0 - abs(fbm2(x * 0.00085 + 7.1, z * 0.00085 - 4.3, 3));
  let massif = pow(clamp(ridge1, 0.0, 1.0), 1.85);
  // Secondary varied summit domes & crags (~450m scale)
  let crag = pow(clamp(fbm2(x * 0.0021 - 2.4, z * 0.0021 + 8.9, 2) * 0.5 + 0.5, 0.0, 1.0), 1.45);
  // Broad regional verticality pockets (~1.1km scale)
  let pocket = smoothstep(-0.45, 0.55, fbm2(x * 0.00055 - 11.2, z * 0.00055 + 3.7, 2));

  let diverseCeiling = 55.0 + (massif * 235.0 + crag * 125.0) * (0.35 + 0.65 * pocket);
  let flatCeiling = 210.0;
  let blended = mix(flatCeiling, diverseCeiling, clamp(midRelief, 0.0, 1.8));
  // Taper down smoothly near the Arbiter so the final approach stays stark and exposed
  return clamp(mix(95.0, blended, 0.25 + 0.75 * proximityCalm), 48.0, 435.0);
}

// Layer 2B: Karst Depth Surface (~350m-1.3km scale)
// Controls HOW DEEP the karst caves, sinkholes, and canyons carve downward at each (x, z):
//   - Shallow zones: solid bedrock sits close to the surface (~30-50m below localCeiling)
//   - Deep karst zones: plunges down to -160m below macroY (300-500m vertical chasms & stacked caverns!)
fn getKarstFloor(x: f32, z: f32, localCeiling: f32, proximityCalm: f32) -> f32 {
  let depthVar = params.tunables2.x;
  let broad = smoothstep(-0.38, 0.48, fbm2(x * 0.00072 + 15.3, z * 0.00072 - 8.2, 3));
  let chasm = pow(clamp(fbm2(x * 0.0020 - 9.1, z * 0.0020 + 6.4, 2) * 0.5 + 0.5, 0.0, 1.0), 1.65);
  // 0 = shallow solid shelf, 1 = plunging deep karst abyss
  let deepMask = clamp(broad * 0.65 + chasm * 0.55, 0.0, 1.0);

  let shallowFloor = max(12.0, localCeiling - 42.0);
  let deepFloor = -155.0 * proximityCalm;
  let variedFloor = mix(shallowFloor, deepFloor, deepMask);

  let uniformFloor = 8.0;
  return mix(uniformFloor, variedFloor, clamp(depthVar, 0.0, 1.5));
}

// Layer 2C: Large-Scale Ruggedness / Smoothness Field (~1.2km-3.5km scale)
// Determines whether a region's small-scale terrain is sleek/wind-sculpted (0.15)
// or hyper-jagged, warped, stratified, and fractured (1.25)!
fn getRuggedness(x: f32, z: f32) -> f32 {
  let ruggedVar = params.tunables2.y;
  let macroReg = fbm2(x * 0.00042 - 6.7, z * 0.00042 + 12.4, 2);
  let subReg = fbm2(x * 0.00095 + 3.8, z * 0.00095 - 7.1, 2);
  let raw = smoothstep(-0.55, 0.55, macroReg * 0.72 + subReg * 0.28);
  // 0.14 = sleek smooth sculptural rock, 1.30 = craggy shattered karst
  let varied = mix(0.14, 1.30, raw);
  return mix(1.0, varied, clamp(ruggedVar, 0.0, 1.5));
}

fn sampleDensityLocal(x: f32, localY: f32, z: f32) -> f32 {
  if (localY <= -168.0) { return 2.5; }

  let rSanctum = length(vec2<f32>(x, z + 9500.0));
  if (rSanctum < 190.0) {
    return (10.0 - localY) * 0.15;
  }

  let tVert = smoothstep(550.0, 8800.0, rSanctum);
  let vert = (0.24 + tVert * 1.08) * params.tunables.y;
  let proximityCalm = smoothstep(220.0, 6200.0, rSanctum);

  let localCeiling = getMidScaleCeiling(x, z, proximityCalm);
  if (localY >= localCeiling + 22.0) { return -1.8; }

  let karstFloor = getKarstFloor(x, z, localCeiling, proximityCalm);
  if (localY <= karstFloor - 18.0) { return 2.5; }

  let rugged = getRuggedness(x, z);
  let slabThickness = max(35.0, localCeiling - karstFloor);
  let depthFrac = clamp((localY - karstFloor) / slabThickness, 0.0, 1.2);
  let baseSlope = (0.68 - depthFrac * (1.02 / max(0.24, vert))) * 1.48;

  let caveScale = 1.60;
  let scale = 0.011 / caveScale;

  // Smooth zones have gentle flow; rugged zones have wild 3D rock warping + fine crags!
  let warpAmp = (5.0 + 30.0 * rugged) * proximityCalm;
  let warpX = fbm3(x * 0.0055, localY * 0.0055, z * 0.0055, 45.1) * warpAmp;
  let warpZ = fbm3(x * 0.0055 + 17.0, localY * 0.0055, z * 0.0055 - 11.0, 51.4) * warpAmp;
  let wx = x + warpX;
  let wz = z + warpZ;

  let macroRock = fbm3(wx * 0.0065, localY * 0.0022, wz * 0.0065, 42.0) * (0.28 + 0.76 * rugged * proximityCalm);
  let fineCrag = noise3D(wx * 0.018, localY * 0.018, wz * 0.018, 199.0) * 0.28 * max(0.0, rugged - 0.35) * proximityCalm;

  let levelFreq = 6.2831853 / 36.0;
  let rawStrata = cos(localY * levelFreq + fbm3(x * 0.005, 0.0, z * 0.005, 93.0) * 1.2);
  let sharpStrata = sign(rawStrata) * pow(abs(rawStrata), 0.7525);
  let strataTerm = sharpStrata * 0.52 * 0.22 * rugged * proximityCalm;

  var d = baseSlope + macroRock + fineCrag + strataTerm;

  let upperCaveTaper = 1.0 - smoothstep(0.50, 0.88, depthFrac) * 0.72;
  let gScale = 0.028 / caveScale;
  let g1 = gyroid(wx * gScale, localY * gScale * 1.15, wz * gScale);
  let lowTunnelBoost = 1.0 + max(0.0, 1.0 - depthFrac * 1.6) * 0.50;
  let gyroidCarve = (0.58 - abs(g1)) * 1.15 * 0.92 * lowTunnelBoost * upperCaveTaper * (0.35 + 0.65 * proximityCalm) * (0.55 + 0.48 * rugged);
  d = d - max(0.0, gyroidCarve);

  let wA = fbm3(x * scale, localY * scale * 0.9, z * scale, 143.0);
  let wB = fbm3(x * scale + 31.4, localY * scale * 0.9 - 12.7, z * scale + 19.2, 253.0);
  let wormDist = length(vec2<f32>(wA, wB));
  let lowBoost = select(1.0, 1.25, depthFrac < 0.45);
  let tunnelRadius = (0.24 + 0.36 * 0.26) * lowBoost * (0.45 + 0.55 * upperCaveTaper);
  if (wormDist < tunnelRadius) {
    d = d - (1.0 - wormDist / tunnelRadius) * 2.3 * (0.35 + 0.65 * upperCaveTaper);
  }

  let basinNoise = fbm3(x * 0.0017, 0.25, z * 0.0017, 655.0);
  let threshold = 0.55 - params.tunables.z * 0.72;
  let openMask = smoothstep(0.0, 1.0, clamp((basinNoise - threshold) / 0.42, 0.0, 1.0));
  if (openMask > 0.001) {
    let valleyFloor = karstFloor + 18.0 + fbm3(x * 0.006, 0.0, z * 0.006, 743.0) * 14.0;
    let openAirTarget = (valleyFloor - localY) * 0.068;
    d = mix(d, openAirTarget, openMask * 0.88);
  }

  // Smooth variable bedrock floor following the Karst Depth Surface!
  d = max(d, (karstFloor - localY) * 0.32);
  return d;
}

@compute @workgroup_size(4, 4, 4)
fn computeDensity(@builtin(global_invocation_id) gid: vec3<u32>) {
  let gx = params.dims.x;
  let gy = params.dims.y;
  let gz = params.dims.z;
  if (gid.x >= gx || gid.y >= gy || gid.z >= gz) { return; }

  let wx = params.origin.x + f32(gid.x) * params.origin.w;
  let localY = params.origin.y + f32(gid.y) * params.tunables.x;
  let wz = params.origin.z + f32(gid.z) * params.origin.w;

  let idx = (gid.z * gy + gid.y) * gx + gid.x;
  density[idx] = sampleDensityLocal(wx, localY, wz);
}

@compute @workgroup_size(4, 4, 4)
fn computeVertices(@builtin(global_invocation_id) gid: vec3<u32>) {
  let gx = params.dims.x;
  let gy = params.dims.y;
  let gz = params.dims.z;
  if (gid.x >= gx - 1u || gid.y >= gy - 1u || gid.z >= gz - 1u) { return; }

  let strideY = gx;
  let strideZ = gx * gy;
  let idx = gid.z * strideZ + gid.y * strideY + gid.x;

  var v: array<f32, 8>;
  v[0] = density[idx];
  v[1] = density[idx + 1u];
  v[2] = density[idx + strideY];
  v[3] = density[idx + strideY + 1u];
  v[4] = density[idx + strideZ];
  v[5] = density[idx + strideZ + 1u];
  v[6] = density[idx + strideZ + strideY];
  v[7] = density[idx + strideZ + strideY + 1u];

  var mask = 0u;
  for (var i = 0u; i < 8u; i = i + 1u) {
    if (v[i] > 0.0) { mask = mask | (1u << i); }
  }

  let cIdx = (gid.z * gy + gid.y) * gx + gid.x;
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
  let vx = params.origin.x + (f32(gid.x) + avg.x) * params.origin.w;
  let localY = params.origin.y + (f32(gid.y) + avg.y) * params.tunables.x;
  let vz = params.origin.z + (f32(gid.z) + avg.z) * params.origin.w;
  let worldY = localY + getMacroElevation(vx, vz);

  cellVerts[cIdx] = vec4<f32>(vx, worldY, vz, 1.0);
}

fn shadeColor(a: vec3<f32>, b: vec3<f32>, c: vec3<f32>) -> vec3<f32> {
  let n = normalize(cross(b - a, c - a));
  let avgY = (a.y + b.y + c.y) / 3.0;
  let avgZ = (a.z + b.z + c.z) / 3.0;
  let yNorm = clamp(avgY / 950.0, 0.0, 1.0);
  let strata = 0.88 + 0.14 * sin(avgY * 0.18);

  let cFloor = vec3<f32>(0.14, 0.16, 0.21);
  let cWall  = vec3<f32>(0.045, 0.052, 0.074);
  let cUnder = vec3<f32>(0.015, 0.018, 0.028);
  let cWarm  = vec3<f32>(0.25, 0.10, 0.055);
  let cDeep  = vec3<f32>(0.018, 0.028, 0.042);

  var col = vec3<f32>(0.0);
  if (n.y > 0.55) {
    col = mix(cDeep, cFloor, min(1.0, yNorm * 1.1 + 0.3));
    if (avgZ > 1500.0 && avgZ < 6800.0) { col = mix(col, cWarm, 0.52); }
  } else if (n.y < -0.35) {
    col = cUnder;
  } else {
    col = mix(cDeep, cWall, yNorm) * strata;
    if (avgZ > 1500.0 && avgZ < 6800.0) { col = mix(col, cWarm, 0.35); }
  }
  return col;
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

  let c1 = vec4<f32>(shadeColor(p0, p1, p2), 1.0);
  let c2 = vec4<f32>(shadeColor(p0, p4, p3), 1.0);

  outVerts[base + 0u] = Vertex(vec4<f32>(p0, 1.0), c1);
  outVerts[base + 1u] = Vertex(vec4<f32>(p1, 1.0), c1);
  outVerts[base + 2u] = Vertex(vec4<f32>(p2, 1.0), c1);
  outVerts[base + 3u] = Vertex(vec4<f32>(p0, 1.0), c2);
  outVerts[base + 4u] = Vertex(vec4<f32>(p4, 1.0), c2);
  outVerts[base + 5u] = Vertex(vec4<f32>(p3, 1.0), c2);
}

@compute @workgroup_size(4, 4, 4)
fn emitQuads(@builtin(global_invocation_id) gid: vec3<u32>) {
  let gx = params.dims.x;
  let gy = params.dims.y;
  let gz = params.dims.z;
  if (gid.x < 1u || gid.y < 1u || gid.z < 1u || gid.x >= gx - 1u || gid.y >= gy - 1u || gid.z >= gz - 1u) {
    return;
  }

  let sy = gx;
  let sz = gx * gy;
  let gIdx = gid.z * sz + gid.y * sy + gid.x;
  let solid0 = density[gIdx] > 0.0;

  let ix = gid.x;
  let iy = gid.y;
  let iz = gid.z;

  if (solid0 != (density[gIdx + 1u] > 0.0)) {
    emitQuad(
      cellVerts[(iz - 1u) * sz + (iy - 1u) * sy + ix],
      cellVerts[(iz - 1u) * sz + iy * sy + ix],
      cellVerts[iz * sz + iy * sy + ix],
      cellVerts[iz * sz + (iy - 1u) * sy + ix],
      !solid0
    );
  }
  if (solid0 != (density[gIdx + sy] > 0.0)) {
    emitQuad(
      cellVerts[(iz - 1u) * sz + iy * sy + (ix - 1u)],
      cellVerts[iz * sz + iy * sy + (ix - 1u)],
      cellVerts[iz * sz + iy * sy + ix],
      cellVerts[(iz - 1u) * sz + iy * sy + ix],
      !solid0
    );
  }
  if (solid0 != (density[gIdx + sz] > 0.0)) {
    emitQuad(
      cellVerts[iz * sz + (iy - 1u) * sy + (ix - 1u)],
      cellVerts[iz * sz + (iy - 1u) * sy + ix],
      cellVerts[iz * sz + iy * sy + ix],
      cellVerts[iz * sz + iy * sy + (ix - 1u)],
      !solid0
    );
  }
}
`;

const RENDER_WGSL = /* wgsl */ `
struct FrameUniforms {
  viewProj: mat4x4<f32>,
  camPos: vec4<f32>,   // xyz, fogDensity
  pulsarDir: vec4<f32>,
};

struct Vertex {
  pos: vec4<f32>,
  col: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> verts: array<Vertex>;

struct VSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) color: vec3<f32>,
};

@vertex
fn vsMain(@builtin(vertex_index) vIdx: u32) -> VSOut {
  let v = verts[vIdx];
  var out: VSOut;
  out.clipPos = frame.viewProj * vec4<f32>(v.pos.xyz, 1.0);
  out.worldPos = v.pos.xyz;
  out.color = v.col.rgb;
  return out;
}

@fragment
fn fsMain(in: VSOut) -> @location(0) vec4<f32> {
  // Crisp flat-shaded face normal from screen-space derivatives
  let n = normalize(cross(dpdx(in.worldPos), dpdy(in.worldPos)));

  let pulsarL = normalize(frame.pulsarDir.xyz);
  let arbiterL = normalize(vec3<f32>(0.0, 1920.0, -9500.0) - in.worldPos);

  let diffPulsar = max(0.0, dot(n, pulsarL)) * vec3<f32>(0.74, 0.89, 1.0) * 1.85;
  let diffArbiter = max(0.0, dot(n, arbiterL)) * vec3<f32>(1.0, 0.64, 0.34) * 0.75;
  let hemi = mix(vec3<f32>(0.08, 0.07, 0.08), vec3<f32>(0.24, 0.32, 0.48), n.y * 0.5 + 0.5);

  var col = in.color * (diffPulsar + diffArbiter + hemi);

  // Exponential twilight-indigo atmospheric fog
  let dist = length(in.worldPos - frame.camPos.xyz);
  let fogDensity = frame.camPos.w;
  let fogFactor = 1.0 - exp(-pow(dist * fogDensity, 2.0));
  let fogCol = vec3<f32>(0.042, 0.062, 0.118);
  col = mix(col, fogCol, clamp(fogFactor, 0.0, 1.0));

  // Linear -> sRGB output
  let srgb = pow(max(col, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
  return vec4<f32>(srgb, 1.0);
}
`;

// Minimal 4x4 perspective & view matrix helpers (zero external deps)
function mat4Perspective(fovRad, aspect, near, far) {
  const f = 1 / Math.tan(fovRad * 0.5);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, far * nf, -1,
    0, 0, far * near * nf, 0,
  ]);
}

function mat4Multiply(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function mat4View(eyeX, eyeY, eyeZ, yaw, pitch) {
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const fx = -sy * cp, fy = sp, fz = -cy * cp;
  const rx = cy, ry = 0, rz = -sy;
  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  return new Float32Array([
    rx, ux, -fx, 0,
    ry, uy, -fy, 0,
    rz, uz, -fz, 0,
    -(rx * eyeX + ry * eyeY + rz * eyeZ),
    -(ux * eyeX + uy * eyeY + uz * eyeZ),
    (fx * eyeX + fy * eyeY + fz * eyeZ),
    1,
  ]);
}

async function initWebGPULab() {
  const statusEl = document.getElementById('gpu-status');
  const statsEl = document.getElementById('gpu-stats');
  const canvas = document.getElementById('gpu-canvas');

  if (!navigator.gpu) {
    statusEl.textContent = 'WEBGPU NOT SUPPORTED IN THIS BROWSER (TRY CHROME / EDGE / SAFARI 18+)';
    statusEl.style.color = '#ff6b6b';
    return;
  }

  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) {
    statusEl.textContent = 'NO WEBGPU ADAPTER FOUND';
    return;
  }

  const device = await adapter.requestDevice();
  const context = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();

  let depthTex = null;
  function resize() {
    const dpr = Math.min(window.devicePixelRatio, 1.5);
    canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
    canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
    context.configure({ device, format, alphaMode: 'opaque' });
    if (depthTex) depthTex.destroy();
    depthTex = device.createTexture({
      size: [canvas.width, canvas.height],
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }
  resize();
  window.addEventListener('resize', resize);

  // GPU Buffers
  const totalVoxels = GX * GY * GZ;
  const paramsBuf = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const densityBuf = device.createBuffer({ size: totalVoxels * 4, usage: GPUBufferUsage.STORAGE });
  const cellVertsBuf = device.createBuffer({ size: totalVoxels * 16, usage: GPUBufferUsage.STORAGE });
  const outVertsBuf = device.createBuffer({ size: MAX_VERTS * 32, usage: GPUBufferUsage.STORAGE });
  const indirectBuf = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  });
  const readbackBuf = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const frameUniformBuf = device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  const computeModule = device.createShaderModule({ code: COMPUTE_WGSL });
  const renderModule = device.createShaderModule({ code: RENDER_WGSL });

  const computeBindLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ],
  });
  const computeLayout = device.createPipelineLayout({ bindGroupLayouts: [computeBindLayout] });

  const pipeDensity = device.createComputePipeline({
    layout: computeLayout,
    compute: { module: computeModule, entryPoint: 'computeDensity' },
  });
  const pipeVerts = device.createComputePipeline({
    layout: computeLayout,
    compute: { module: computeModule, entryPoint: 'computeVertices' },
  });
  const pipeQuads = device.createComputePipeline({
    layout: computeLayout,
    compute: { module: computeModule, entryPoint: 'emitQuads' },
  });

  const computeBindGroup = device.createBindGroup({
    layout: computeBindLayout,
    entries: [
      { binding: 0, resource: { buffer: paramsBuf } },
      { binding: 1, resource: { buffer: densityBuf } },
      { binding: 2, resource: { buffer: cellVertsBuf } },
      { binding: 3, resource: { buffer: outVertsBuf } },
      { binding: 4, resource: { buffer: indirectBuf } },
    ],
  });

  const renderPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: renderModule, entryPoint: 'vsMain' },
    fragment: { module: renderModule, entryPoint: 'fsMain', targets: [{ format }] },
    primitive: { topology: 'triangle-list', cullMode: 'back' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
  });

  const renderBindGroup = device.createBindGroup({
    layout: renderPipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: frameUniformBuf } },
      { binding: 1, resource: { buffer: outVertsBuf } },
    ],
  });

  // Camera & interactive controls
  const cam = { x: 0, y: 1280, z: 10500, yaw: 0, pitch: -0.24, speed: 360 };
  const keys = {};
  window.addEventListener('keydown', (e) => { keys[e.code] = true; });
  window.addEventListener('keyup', (e) => { keys[e.code] = false; });
  canvas.addEventListener('click', () => canvas.requestPointerLock?.());
  window.addEventListener('mousemove', (e) => {
    if (document.pointerLockElement !== canvas) return;
    cam.yaw -= e.movementX * 0.0022;
    cam.pitch = Math.max(-1.48, Math.min(1.48, cam.pitch - e.movementY * 0.0022));
  });
  window.addEventListener('wheel', (e) => {
    cam.speed = Math.max(40, Math.min(2500, cam.speed * (e.deltaY < 0 ? 1.18 : 0.85)));
  });

  const slVoxel = document.getElementById('sl-voxel');
  const valVoxel = document.getElementById('val-voxel');
  const slMid = document.getElementById('sl-mid');
  const valMid = document.getElementById('val-mid');
  const slDepth = document.getElementById('sl-depth');
  const valDepth = document.getElementById('val-depth');
  const slRugged = document.getElementById('sl-rugged');
  const valRugged = document.getElementById('val-rugged');
  const slVert = document.getElementById('sl-vert');
  const valVert = document.getElementById('val-vert');
  const slBasin = document.getElementById('sl-basin');
  const valBasin = document.getElementById('val-basin');
  const btnRecenter = document.getElementById('btn-recenter');

  let lastVertCount = 0;
  let lastComputeMs = 0;
  let readingBack = false;

  async function rebuildOnGPU() {
    const voxelSize = parseFloat(slVoxel.value);
    const midRelief = parseFloat(slMid.value);
    const karstDepthVar = parseFloat(slDepth.value);
    const ruggedVar = parseFloat(slRugged.value);
    const vertScale = parseFloat(slVert.value);
    const openBasins = parseFloat(slBasin.value);
    const spanKm = ((GX * voxelSize) / 1000).toFixed(1);
    valVoxel.textContent = `${voxelSize}m (${spanKm} km)`;
    valMid.textContent = midRelief.toFixed(2);
    valDepth.textContent = karstDepthVar.toFixed(2);
    valRugged.textContent = ruggedVar.toFixed(2);
    valVert.textContent = vertScale.toFixed(2);
    valBasin.textContent = openBasins.toFixed(2);

    const originX = cam.x - (GX * voxelSize) * 0.5;
    const originZ = cam.z - (GZ * voxelSize) * 0.5;
    const localYMin = -170.0;
    const localYStep = 615.0 / (GY - 1);

    const pData = new ArrayBuffer(64);
    const f32 = new Float32Array(pData);
    const u32 = new Uint32Array(pData);
    f32[0] = originX; f32[1] = localYMin; f32[2] = originZ; f32[3] = voxelSize;
    u32[4] = GX; u32[5] = GY; u32[6] = GZ; u32[7] = MAX_VERTS;
    f32[8] = localYStep; f32[9] = vertScale; f32[10] = openBasins; f32[11] = midRelief;
    f32[12] = karstDepthVar; f32[13] = ruggedVar; f32[14] = 0; f32[15] = 0;

    device.queue.writeBuffer(paramsBuf, 0, pData);
    device.queue.writeBuffer(indirectBuf, 0, new Uint32Array([0, 1, 0, 0]));

    const t0 = performance.now();
    const enc = device.createCommandEncoder();
    const cPass = enc.beginComputePass();
    cPass.setBindGroup(0, computeBindGroup);

    cPass.setPipeline(pipeDensity);
    cPass.dispatchWorkgroups(Math.ceil(GX / 4), Math.ceil(GY / 4), Math.ceil(GZ / 4));

    cPass.setPipeline(pipeVerts);
    cPass.dispatchWorkgroups(Math.ceil((GX - 1) / 4), Math.ceil((GY - 1) / 4), Math.ceil((GZ - 1) / 4));

    cPass.setPipeline(pipeQuads);
    cPass.dispatchWorkgroups(Math.ceil(GX / 4), Math.ceil(GY / 4), Math.ceil(GZ / 4));
    cPass.end();

    if (!readingBack) {
      enc.copyBufferToBuffer(indirectBuf, 0, readbackBuf, 0, 16);
    }
    device.queue.submit([enc.finish()]);
    await device.queue.onSubmittedWorkDone();
    lastComputeMs = performance.now() - t0;

    if (!readingBack) {
      readingBack = true;
      await readbackBuf.mapAsync(GPUMapMode.READ);
      lastVertCount = new Uint32Array(readbackBuf.getMappedRange())[0];
      readbackBuf.unmap();
      readingBack = false;
    }
  }

  slVoxel.addEventListener('input', () => rebuildOnGPU());
  slMid.addEventListener('input', () => rebuildOnGPU());
  slDepth.addEventListener('input', () => rebuildOnGPU());
  slRugged.addEventListener('input', () => rebuildOnGPU());
  slVert.addEventListener('input', () => rebuildOnGPU());
  slBasin.addEventListener('input', () => rebuildOnGPU());
  btnRecenter.addEventListener('click', () => rebuildOnGPU());

  statusEl.textContent = `WEBGPU ACTIVE · ${GX}×${GY}×${GZ} (${(totalVoxels / 1e6).toFixed(2)}M VOXELS)`;
  await rebuildOnGPU();

  let lastTime = performance.now();
  let fpsAccum = 0, fpsFrames = 0, fpsDisplay = 60;
  const pulsarDir = [-0.46, 0.68, 0.56];
  const pLen = Math.hypot(...pulsarDir);

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;
    fpsAccum += dt;
    fpsFrames++;
    if (fpsAccum >= 0.35) {
      fpsDisplay = Math.round(fpsFrames / fpsAccum);
      fpsAccum = 0;
      fpsFrames = 0;
    }

    const spd = cam.speed * (keys.ShiftLeft || keys.ShiftRight ? 3.0 : 1.0);
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    const fwdX = -sy * cp, fwdY = sp, fwdZ = -cy * cp;
    const rightX = cy, rightZ = -sy;

    if (keys.KeyW) { cam.x += fwdX * spd * dt; cam.y += fwdY * spd * dt; cam.z += fwdZ * spd * dt; }
    if (keys.KeyS) { cam.x -= fwdX * spd * dt; cam.y -= fwdY * spd * dt; cam.z -= fwdZ * spd * dt; }
    if (keys.KeyD) { cam.x += rightX * spd * dt; cam.z += rightZ * spd * dt; }
    if (keys.KeyA) { cam.x -= rightX * spd * dt; cam.z -= rightZ * spd * dt; }
    if (keys.Space) cam.y += spd * dt;
    if (keys.KeyC || keys.ControlLeft) cam.y -= spd * dt;

    const proj = mat4Perspective((64 * Math.PI) / 180, canvas.width / canvas.height, 1.5, 35000);
    const view = mat4View(cam.x, cam.y, cam.z, cam.yaw, cam.pitch);
    const vp = mat4Multiply(proj, view);

    const frameData = new Float32Array(24);
    frameData.set(vp, 0);
    frameData[16] = cam.x; frameData[17] = cam.y; frameData[18] = cam.z; frameData[19] = 0.000048;
    frameData[20] = pulsarDir[0] / pLen; frameData[21] = pulsarDir[1] / pLen; frameData[22] = pulsarDir[2] / pLen; frameData[23] = 0;
    device.queue.writeBuffer(frameUniformBuf, 0, frameData);

    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: context.getCurrentTexture().createView(),
        clearValue: { r: 0.042, g: 0.062, b: 0.118, a: 1.0 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: depthTex.createView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    pass.setPipeline(renderPipeline);
    pass.setBindGroup(0, renderBindGroup);
    pass.drawIndirect(indirectBuf, 0);
    pass.end();
    device.queue.submit([enc.finish()]);

    const tris = Math.round(Math.min(lastVertCount, MAX_VERTS) / 3);
    statsEl.textContent =
      `${fpsDisplay} FPS · GPU MESH: ${lastComputeMs.toFixed(1)} ms · ${(tris / 1000).toFixed(0)}k TRIS · POS (${Math.round(cam.x)}, ${Math.round(cam.y)}, ${Math.round(cam.z)})`;
  }
  requestAnimationFrame(frame);
}

initWebGPULab();
