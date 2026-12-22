import * as THREE from 'three/webgpu';
import { cameraPosition, cameraViewMatrix, clamp, float, positionWorld, vec3, vec4, vertexColor, wgslFn } from 'three/tsl';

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

const unpackColor = wgslFn(/* wgsl */ `
  fn unpackTerrainColor(v: f32) -> vec3<f32> {
    let u = u32(round(v));
    let c = vec3<f32>(f32(u >> 16u), f32((u >> 8u) & 255u), f32(u & 255u)) / 255.0;
    return c * c;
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
      n = normalize(mix(s, mix(facet, s, 0.85 * smoothstep(0.1, 0.55, dot(facet, s))), far));
    }
    return normalize(n - (slope - n * dot(slope, n)));
  }
`);

// Faint light from below and behind, so rock that no lamp reaches still shows its shape
const CAVE_GLOW = vec3(0.0052, 0.0064, 0.0098);
const CAVE_GLOW_DIR = vec3(0.48, -0.60, -0.64);

// The vertex 'color' attribute holds a packed colour in x and the smooth normal in yzw (see emitQuad in gpuTerrain.js).
// All close-up detail is generated per pixel here.
export function createTerrainMaterial() {
  const data = vertexColor();
  const dist = positionWorld.distance(cameraPosition).toVar('terrainDistance');
  const detail = rockDetail(positionWorld, dist).toVar('rockDetailValue');
  // Not normalWorld: it breaks on geometry without a normal attribute in three r170
  const facet = positionWorld.dFdx().cross(positionWorld.dFdy()).normalize();
  const normal = shadingNormal(facet, data.yzw, detail.xyz, dist).toVar('terrainNormalValue');

  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.05, flatShading: true, side: THREE.FrontSide });
  mat.colorNode = unpackColor(data.x).mul(float(1).add(detail.w));
  mat.roughnessNode = clamp(float(0.9).sub(detail.w.mul(0.25)), 0.74, 0.98);
  mat.emissiveNode = CAVE_GLOW.mul(normal.dot(CAVE_GLOW_DIR).mul(0.5).add(0.6)).mul(float(1).add(detail.w));
  mat.normalNode = cameraViewMatrix.mul(vec4(normal, 0)).xyz;
  return mat;
}
