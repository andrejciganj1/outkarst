import * as THREE from 'three/webgpu';
import { burnAt, burnColor } from './burn.js';
import { CRYSTAL_POWER, crystalColor } from './crystals.js';
import { addHaze } from './haze.js';
import { SANCTUM_X, SANCTUM_Z } from './terrainMath.js';
import { attribute, cameraPosition, cameraViewMatrix, clamp, float, output, positionLocal, positionWorld, select, uniform, varying, vec3, vec4, vertexColor, wgslFn } from 'three/tsl';

// Value noise with its analytic gradient: xyz = gradient, w = value in -1..1
const noiseGrad = wgslFn(/* wgsl */ `
  fn rockNoiseGrad(p: vec3<f32>) -> vec4<f32> {
    let i = vec3<i32>(floor(p));
    let f = fract(p);
    let u = f * f * (3.0 - 2.0 * f);
    let du = 6.0 * f * (1.0 - f);
    var v: array<f32, 8>;
    for (var k = 0; k < 8; k = k + 1) {
      let c = bitcast<vec3<u32>>(i + vec3<i32>(k & 1, (k >> 1) & 1, (k >> 2) & 1));
      var h = c.x * 374761393u + c.y * 668265263u + c.z * 2147483647u;
      h = (h ^ (h >> 15u)) * 0x846ca68bu;
      h = h ^ (h >> 16u);
      v[k] = f32(h & 0xffffffu) / 8388608.0 - 1.0;
    }
    let x00 = mix(v[0], v[1], u.x); let x10 = mix(v[2], v[3], u.x);
    let x01 = mix(v[4], v[5], u.x); let x11 = mix(v[6], v[7], u.x);
    let y0 = mix(x00, x10, u.y); let y1 = mix(x01, x11, u.y);
    let dx = mix(mix(v[1] - v[0], v[3] - v[2], u.y), mix(v[5] - v[4], v[7] - v[6], u.y), u.z);
    let dy = mix(x10 - x00, x11 - x01, u.z);
    return vec4<f32>(vec3<f32>(dx, dy, y1 - y0) * du, mix(y0, y1, u.z));
  }
`);

// Rock relief for the pixel at p, seen from dist metres: xyz = slope of the relief, w = brightness change.
// Each layer fades out before its features shrink to a pixel, so distant rock neither shimmers nor costs anything.
const rockDetail = wgslFn(/* wgsl */ `
  fn rockDetail(p: vec3<f32>, dist: f32) -> vec4<f32> {
    var slope = vec3<f32>(0.0);
    var tone = 0.0;

    let wBroad = 1.0 - smoothstep(160.0, 480.0, dist);
    if (wBroad <= 0.0) { return vec4<f32>(0.0); }
    // Broad lumps, flattened so they read as sediment layers on walls
    let k1 = vec3<f32>(0.27, 0.62, 0.27);
    let n1 = rockNoiseGrad(p * k1);
    slope += n1.xyz * k1 * 0.32 * wBroad;
    tone += n1.w * 0.10 * wBroad;

    let wCrack = 1.0 - smoothstep(60.0, 190.0, dist);
    if (wCrack > 0.0) {
      let k3 = vec3<f32>(1.15, 1.5, 1.15);
      let n3 = rockNoiseGrad(p * k3 + vec3<f32>(5.7, 1.3, 8.9));
      slope += n3.xyz * k3 * 0.15 * wCrack;
      tone += n3.w * 0.09 * wCrack;

      // Short jagged cracks: where a roughly warped noise crosses zero, only inside patches of fractured rock
      let q = p * vec3<f32>(0.44, 0.30, 0.44) + n3.xyz * 0.13 + vec3<f32>(17.3, 4.1, 9.7);
      let n2 = rockNoiseGrad(q);
      let crack = (1.0 - smoothstep(0.0, 0.07, abs(n2.w))) * smoothstep(0.02, 0.30, n1.w) * wCrack;
      slope += n2.xyz * sign(n2.w) * crack * 0.35;
      tone -= crack * 0.30;
    }

    let wGrit = 1.0 - smoothstep(12.0, 48.0, dist);
    if (wGrit > 0.0) {
      let n4 = rockNoiseGrad(p * 4.3);
      let n5 = rockNoiseGrad(p * 11.0 + vec3<f32>(3.1, 7.7, 1.9));
      slope += (n4.xyz * 0.17 + n5.xyz * 0.12) * wGrit;
      tone += (n4.w * 0.08 + n5.w * 0.09) * wGrit;
    }
    return vec4<f32>(slope, tone);
  }
`, [noiseGrad]);

// Rock too far away for rockDetail: layers in the walls and broad patches on level ground, large enough to be seen from
// kilometres away. Without them distant land is one plain colour and looks close. xyz = slope, w = brightness change;
// the brightness also decides the tint (farTint). up: how level the ground is, 0..1
const farDetail = wgslFn(/* wgsl */ `
  fn farDetail(p: vec3<f32>, dist: f32, up: f32) -> vec4<f32> {
    let near = smoothstep(180.0, 650.0, dist);
    if (near <= 0.0) { return vec4<f32>(0.0); }
    let wall = 1.0 - smoothstep(0.55, 0.92, up);
    let broad = rockNoiseGrad(p * vec3<f32>(0.0046, 0.0075, 0.0046) + vec3<f32>(3.7, 9.2, 1.4));
    var tone = broad.w * mix(0.46, 0.20, wall);
    var slope = broad.xyz * vec3<f32>(0.0046, 0.0075, 0.0046) * 14.0;
    // Patches of rubble and bare rock, until they shrink to a few pixels
    let wPatch = 1.0 - smoothstep(2200.0, 5200.0, dist);
    if (wPatch > 0.0) {
      let k = vec3<f32>(0.021, 0.034, 0.021);
      let n = rockNoiseGrad(p * k + vec3<f32>(8.1, 2.6, 5.3));
      tone += n.w * 0.24 * wPatch;
      slope += n.xyz * k * 6.0 * wPatch;
    }
    if (wall > 0.0) {
      // Layers about 50m thick, and thinner ones between them; bent, and not the same everywhere
      let y = p.y + broad.w * 26.0;
      let thick = rockNoiseGrad(vec3<f32>(p.x * 0.0011, y * 0.040, p.z * 0.0011));
      tone += thick.w * 0.68 * wall;
      let wThin = 1.0 - smoothstep(1500.0, 3800.0, dist);
      if (wThin > 0.0) {
        let thin = rockNoiseGrad(vec3<f32>(p.x * 0.003 + 7.0, y * 0.13, p.z * 0.003));
        tone += thin.w * 0.36 * wall * wThin;
        slope.y += thin.y * 0.13 * 1.6 * wall * wThin;
      }
    }
    return vec4<f32>(slope, tone) * near;
  }
`, [noiseGrad]);
// Light layers are a little warmer, dark ones cooler
const farTint = (tone) => vec3(1).add(vec3(1.18, 1, 0.78).mul(tone)).max(0.35);

// The horizon beyond the rings (volumetricWorld.js) gets the same layers
export function layeredHorizon(color, up) {
  return color.mul(farTint(farDetail(positionWorld, positionWorld.distance(cameraPosition), up).w));
}

// The same for sand: wind ripples that wander and fork, and fine grain
const sandDetail = wgslFn(/* wgsl */ `
  fn sandDetail(p: vec3<f32>, dist: f32) -> vec4<f32> {
    let fade = 1.0 - smoothstep(25.0, 85.0, dist);
    if (fade <= 0.0) { return vec4<f32>(0.0); }
    let bend = rockNoiseGrad(vec3<f32>(p.x * 0.16, 3.0, p.z * 0.16));
    let small = rockNoiseGrad(vec3<f32>(p.x * 0.7, 9.0, p.z * 0.7));
    let phase = p.z * 6.4 + p.x * 1.5 + bend.w * 7.0 + small.w * 1.1;
    let along = vec3<f32>(1.5 + bend.x * 1.12, 0.0, 6.4 + bend.z * 1.12);
    let strength = fade * (0.55 + 0.45 * smoothstep(-0.4, 0.4, bend.w));
    var slope = along * cos(phase) * 0.028 * strength;
    var tone = sin(phase) * 0.05 * strength;
    let grain = 1.0 - smoothstep(4.0, 16.0, dist);
    if (grain > 0.0) {
      let g = rockNoiseGrad(p * 19.0);
      slope += g.xyz * 0.07 * grain;
      tone += g.w * 0.06 * grain;
    }
    return vec4<f32>(slope, tone);
  }
`, [noiseGrad]);

// One call, not a select() of two: three.js works out what both branches share inside the first one only, and the other
// then sees a distance of 0
const surfaceDetail = wgslFn(/* wgsl */ `
  fn surfaceDetail(p: vec3<f32>, dist: f32, sand: f32) -> vec4<f32> {
    if (sand > 0.5) { return sandDetail(p, dist); }
    return rockDetail(p, dist);
  }
`, [sandDetail, rockDetail]);

const unpackColor = wgslFn(/* wgsl */ `
  fn unpackTerrainColor(v: f32) -> vec3<f32> {
    let u = u32(round(abs(v)));
    let c = vec3<f32>(f32(u >> 16u), f32((u >> 8u) & 255u), f32(u & 255u)) / 255.0;
    return c * c;
  }
`);

// The reverse of packNormal in gpuTerrain.js
const unpackNormal = wgslFn(/* wgsl */ `
  fn unpackTerrainNormal(v: f32) -> vec3<f32> {
    let u = u32(max(v, 1.0) - 1.0);
    let o = vec2<f32>(f32(u / 2048u), f32(u % 2048u)) / 2047.0 * 2.0 - 1.0;
    let y = 1.0 - abs(o.x) - abs(o.y);
    let s = select(vec2<f32>(-1.0), vec2<f32>(1.0), o >= vec2<f32>(0.0));
    let xz = select((1.0 - abs(o.yx)) * s, o, y >= 0.0);
    return normalize(vec3<f32>(xz.x, y, xz.y));
  }
`);

// The light of the crystals is known per vertex only; this gives the rock its relief in it, as lit by the ones nearby
const crystalRelief = wgslFn(/* wgsl */ `
  fn crystalRelief(p: vec3<f32>, n: vec3<f32>, smoothN: vec3<f32>, a: vec3<f32>, b: vec3<f32>, c: vec3<f32>) -> f32 {
    var sum = vec3<f32>(0.0);
    var at = array<vec3<f32>, 3>(a, b, c);
    for (var k = 0; k < 3; k = k + 1) {
      let to = at[k] - p;
      let d2 = dot(to, to) + 4.0;
      sum += to / (d2 * d2);
    }
    let dir = sum / max(length(sum), 1e-12);
    let near = 1.0 - smoothstep(70.0, 110.0, min(length(a - p), min(length(b - p), length(c - p))));
    return mix(1.0, clamp((dot(n, dir) + 0.35) / max(dot(normalize(smoothN), dir) + 0.35, 0.3), 0.25, 2.0), near);
  }
`);

// Shading normal in world space. The facets are softened with the smooth field normal, which hides the steps of the
// 5m grid; where the two disagree (thin edges) the facet wins. Close to the camera the facet is left out: its
// per-pixel differences drown in float32 rounding far from the origin and leave black specks. The relief is then
// added along the surface.
const shadingNormal = wgslFn(/* wgsl */ `
  fn terrainNormal(facet: vec3<f32>, smoothN: vec3<f32>, slope: vec3<f32>, dist: f32) -> vec3<f32> {
    let s = smoothN / max(length(smoothN), 1e-4);
    var n = s;
    let far = smoothstep(8.0, 20.0, dist);
    if (far > 0.0) {
      n = normalize(mix(s, mix(facet, s, 0.93 * smoothstep(-0.25, 0.3, dot(facet, s))), far));
    }
    return normalize(n - (slope - n * dot(slope, n)));
  }
`);

// Faint light from below and behind, so rock that no lamp reaches still shows its shape
const CAVE_GLOW = vec3(0.0052, 0.0064, 0.0098);
const CAVE_GLOW_DIR = vec3(0.48, -0.60, -0.64);

const ARBITER_EYE = vec3(SANCTUM_X, 1920, SANCTUM_Z);

// Above 1 at a lowered resolution: the relief then fades out nearer by, as its features shrink to a pixel sooner
export const uCoarse = uniform(1);

// The vertex 'color' attribute holds packed numbers: colour (negative for sand), smooth normal, daylight, crystal light
// (see emitQuad in gpuTerrain.js).
// All close-up detail is generated per pixel here.
export function createTerrainMaterial() {
  const data = vertexColor();
  const dist = positionWorld.distance(cameraPosition).toVar('terrainDistance');
  const seenFrom = dist.mul(uCoarse).toVar('terrainDetailDistance');
  const sand = varying(select(data.x.lessThan(0), 1, 0).toFloat(), 'terrainSand');
  const detail = surfaceDetail(positionWorld, seenFrom, sand).toVar('surfaceDetailValue');
  const smoothNormal = varying(unpackNormal(data.y), 'terrainSmoothNormal');
  const layers = select(sand.greaterThan(0.5), vec4(0), farDetail(positionWorld, seenFrom, smoothNormal.y)).toVar('farDetailValue');
  // Not normalWorld: it breaks on geometry without a normal attribute in three r170
  const facet = positionWorld.dFdx().cross(positionWorld.dFdy()).normalize();
  const normal = shadingNormal(facet, smoothNormal, detail.xyz.add(layers.xyz), dist).toVar('terrainNormalValue');

  // Every ring holds rock for its whole square; the part a finer ring draws is collapsed to a point here. That way
  // the finer ring can move without the coarser one being rebuilt.
  const hole = uniform(new THREE.Vector4()).onObjectUpdate(({ object }, self) => { self.value.copy(object.userData.hole); });
  const cell = attribute('gridCell', 'vec4').w;
  const cellX = cell.div(256).floor(), cellZ = cell.mod(256);
  const covered = cellX.greaterThan(hole.x).and(cellX.lessThan(hole.y)).and(cellZ.greaterThan(hole.z)).and(cellZ.lessThan(hole.w));

  const day = varying(data.z.div(256).floor().div(255), 'terrainDay');
  const pulsar = varying(data.z.mod(256).div(255), 'terrainPulsar');
  const glowRoot = varying(data.w.div(255), 'terrainCrystals');
  const nearest = [0, 1, 2].map(() => uniform(new THREE.Vector3(0, -1e4, 0)));

  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.05, flatShading: true, side: THREE.FrontSide });
  mat.userData.nearestCrystals = nearest.map((u) => u.value);
  mat.userData.pulsarShade = pulsar; // Read by the pulsar's light (sky.js)
  mat.aoNode = day;
  mat.positionNode = covered.select(vec3(0, -1e5, 0), positionLocal);
  const rock = varying(unpackColor(data.x), 'terrainColor').mul(float(1).add(detail.w)).mul(farTint(layers.w)).toVar('terrainRock');
  mat.colorNode = rock;
  mat.roughnessNode = clamp(float(0.9).sub(detail.w.mul(0.25)), 0.74, 0.98);
  const crystalLight = crystalColor().mul(glowRoot.mul(glowRoot)).mul(crystalRelief(positionWorld, normal, smoothNormal, ...nearest)).mul(CRYSTAL_POWER);
  mat.emissiveNode = CAVE_GLOW.mul(normal.dot(CAVE_GLOW_DIR).mul(0.5).add(0.6)).mul(float(1).add(detail.w)).mul(day.mul(0.4).add(0.6))
    .add(rock.mul(crystalLight));
  mat.normalNode = cameraViewMatrix.mul(vec4(normal, 0)).xyz;
  // The ground burns where the Arbiter looks, or just looked. Added after the lighting, since it needs the shadow map:
  // what the Arbiter cannot see does not burn. shade: the shadow of its light, 0..1 (set by the Watcher)
  mat.userData.setBurn = (shade) => {
    const burn = burnAt(positionWorld);
    const seen = normal.dot(ARBITER_EYE.sub(positionWorld).normalize()).smoothstep(0.02, 0.25).mul(shade).toVar('burnSeen');
    addHaze(mat, output.rgb.mul(float(1).sub(burn.char.mul(seen).mul(0.72))).add(burnColor(burn.glow.mul(seen))), day);
    mat.needsUpdate = true;
  };
  return addHaze(mat, output.rgb, day);
}
