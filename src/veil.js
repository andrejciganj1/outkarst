import * as THREE from 'three/webgpu';
import { attribute, cameraPosition, positionWorld, texture, uniform, vec2, vec4, wgslFn } from 'three/tsl';
import { PULSAR_DIR } from './haze.js';

// The bank of cloud between the start of the map and the Arbiter. It is why he cannot see that far: whoever is beyond
// his reach has it in front of him and gets glimpses at most, whoever is within it sees him clearly. It follows
// watcherReach (watcher.js), so the two cannot drift apart. His light shines into it: a glow around him, and a patch
// of light where his gaze passes behind it. The land below it stays in sight.
//
// Drawn as a few curtains, arcs around the Arbiter. Rock hides them like anything else, they move against each other as
// the player walks, and each is only a strip of the screen. Within his reach none are drawn.
const CURTAINS = [
  // radius around the Arbiter, how far its pattern is shifted, drift in m/s, how much of it is cloud
  { radius: 3400, shift: 0.13, drift: 26, cover: 0.60 },
  { radius: 5000, shift: 0.61, drift: -19, cover: 0.60 },
  { radius: 6800, shift: 0.37, drift: 31, cover: 0.58 },
  { radius: 8700, shift: 0.83, drift: -24, cover: 0.56 },
  { radius: 10600, shift: 0.29, drift: 35, cover: 0.54 },
];
const HALF_ARC = 1.35; // Radians to either side of south, where the start is
const BOTTOM = 850, TOP = 4600; // Heights of the geometry; the cloud fades out before them
const HIGH_TOP = 3700; // Where the cloud ends for those he cannot see...
const SUNK_TOP = 1150; // ...and for those on high ground within his reach: a sea of cloud below them
const CLEARING = 1400; // Metres beyond his reach over low ground over which the bank thins out
const RISING = 0.1; // Share of the reach beyond its end over which the cloud closes in front of him
const EASE = 0.9; // Per second

const smooth = (from, to, x) => {
  const t = Math.max(0, Math.min(1, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

// How far the cloud in front of him has parted at this moment, 0..1: a glimpse of some seconds, two or three a minute
export function glimpse(seconds) {
  return smooth(0.68, 0.86, 0.5 + 0.3 * Math.sin(seconds * 0.31) + 0.2 * Math.sin(seconds * 0.47 + 2));
}

// What stands between him and someone dist metres away along the ground, whom he could see up to reach metres away.
// reachLow: how far he sees over low ground
// amount: 0 no cloud at all, 1 the whole bank; height: 0 it lies below them, 1 it towers over him
export function veilAt(dist, reach, reachLow) {
  return { amount: smooth(reachLow, reachLow + CLEARING, dist), height: smooth(reach, reach * (1 + RISING), dist) };
}

// Soft billows that repeat in both directions. r: the cloud, g: finer wisps
function createCloudTexture() {
  const size = 256, data = new Uint8Array(size * size * 4);
  const random = (x, y, seed) => {
    let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 2147483647);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  };
  const noise = (u, v, cells, seed) => {
    const x = u * cells, y = v * cells, ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const at = (i, j) => random((ix + i) % cells, (iy + j) % cells, seed);
    const low = at(0, 0) + (at(1, 0) - at(0, 0)) * sx, high = at(0, 1) + (at(1, 1) - at(0, 1)) * sx;
    return low + (high - low) * sy;
  };
  const layers = (u, v, cells, count, seed) => {
    let sum = 0, weight = 0.5, total = 0;
    for (let i = 0; i < count; i++, weight *= 0.5) {
      sum += weight * noise(u, v, cells << i, seed + i);
      total += weight;
    }
    return sum / total;
  };
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const u = i / size, v = j / size;
      const cloud = smooth(0.22, 0.78, layers(u, v, 4, 5, 11));
      data.set([255 * cloud, 255 * layers(u, v, 16, 3, 71), 0, 255], (j * size + i) * 4);
    }
  }
  const map = new THREE.DataTexture(data, size, size);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

// here: the pattern at this point; up: the same a little closer to the pulsar, for the shading
// curtain: radius, cover, 0, 0; state: amount, height of the top, brightness of his light, how far it has parted
const cloudColor = wgslFn(/* wgsl */ `
  fn veilCloud(p: vec3<f32>, cam: vec3<f32>, here: vec2<f32>, up: vec2<f32>, curtain: vec4<f32>, state: vec4<f32>, eye: vec3<f32>, gaze: vec3<f32>, light: vec3<f32>) -> vec4<f32> {
    let ray = p - cam;
    let dist = length(ray);
    let dir = ray / max(dist, 0.001);
    let pattern = here.x * 0.82 + here.y * 0.18;
    // Ragged at the top, thinning out towards the ground so the land below stays in sight
    let height = p.y + (0.5 - pattern) * 1900.0;
    let body = (1.0 - smoothstep(state.y - 700.0, state.y + 250.0, height)) * smoothstep(${BOTTOM + 50}.0, 1400.0, p.y);
    let edge = 1.0 - curtain.y;
    let density = smoothstep(edge - 0.16, edge + 0.24, pattern) * body;
    let side = 1.0 - smoothstep(${(HALF_ARC - 0.4).toFixed(2)}, ${(HALF_ARC - 0.03).toFixed(2)}, abs(atan2(p.x - eye.x, p.z - eye.z)));
    // Seen along its surface the pattern would be squeezed into stripes
    let out = normalize(p.xz - eye.xz);
    let facing = smoothstep(0.12, 0.5, abs(dot(normalize(dir.xz + vec2<f32>(1e-5)), out)));
    let toEye = eye - cam;
    let off = length(cross(toEye, dir)); // Metres from him to the line of sight
    let ahead = step(0.0, dot(toEye, dir));
    let parted = state.w * ahead * (1.0 - smoothstep(500.0, 1500.0, off + (pattern - 0.5) * 1500.0));
    // Walking through one must not look like walking through a wall
    let alpha = density * side * facing * smoothstep(250.0, 1900.0, dist) * state.x * 0.9 * (1.0 - parted);

    let glow = pow(max(dot(dir, vec3<f32>(${PULSAR_DIR.join(', ')})), 0.0), 3.0);
    let air = vec3<f32>(0.088, 0.118, 0.190) + vec3<f32>(0.05, 0.10, 0.16) * glow;
    let lit = clamp(0.5 + (pattern - (up.x * 0.82 + up.y * 0.18)) * 2.6, 0.0, 1.0);
    let cloud = mix(air * 0.62, air * 1.75 + vec3<f32>(0.01, 0.015, 0.02), lit);

    // His light. Around him it scatters through all the cloud in front
    let halo = (0.95 * exp(-off * off / 360000.0) + 0.30 * exp(-off / 1500.0)) * ahead;
    // And where his gaze passes: a wide patch of light on the curtain
    let q = p - eye;
    let turn = atan2(q.x * gaze.z - q.z * gaze.x, q.x * gaze.x + q.z * gaze.z);
    let patchY = (p.y - 1450.0) / 750.0;
    let sweep = exp(-turn * turn / 0.018 - patchY * patchY) * 0.9;
    let near = exp(-(curtain.x - 3400.0) / 9000.0);
    // Thin cloud lets more of it through than the thick middle of a billow
    let through = mix(1.15, 0.55, density) * (0.7 + 0.6 * lit);
    return vec4<f32>(mix(cloud, air, 1.0 - exp(-dist / 16000.0)) + light * (halo + sweep) * near * through * state.z, alpha);
  }
`);

export class Veil {
  constructor(scene, eye) {
    this.eye = eye;
    this.uState = uniform(new THREE.Vector4(1, HIGH_TOP, 1, 0));
    this.uGaze = uniform(new THREE.Vector3(0, 0, 1));
    this.uLight = uniform(new THREE.Color());
    this.uTime = uniform(0);
    this.amount = this.height = null; // Unknown until the first update

    const map = createCloudTexture();
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false });
    material.forceSinglePass = true;
    const curtain = attribute('curtain', 'vec4');
    const at = vec2(attribute('along', 'float').add(this.uTime.mul(curtain.w)).div(11000).add(curtain.z), positionWorld.y.div(5200).add(curtain.z.mul(1.7)));
    const wisps = at.mul(2.7).add(vec2(this.uTime.mul(0.0011), 0));
    const pattern = vec2(texture(map, at).r, texture(map, wisps).g);
    const higher = vec2(texture(map, at.add(vec2(-0.018, 0.035))).r, texture(map, wisps.add(vec2(-0.02, 0.04))).g);
    const color = cloudColor(positionWorld, cameraPosition, pattern, higher, vec4(curtain.xy, 0, 0), this.uState, uniform(eye), this.uGaze, this.uLight).toVar();
    material.colorNode = color.rgb;
    material.opacityNode = color.a;

    this.curtains = CURTAINS.map(({ radius, shift, drift, cover }) => {
      const geometry = new THREE.CylinderGeometry(radius, radius, TOP - BOTTOM, 64, 1, true, -HALF_ARC, 2 * HALF_ARC);
      const { count } = geometry.attributes.position;
      const along = new Float32Array(count), own = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) {
        along[i] = (geometry.attributes.uv.getX(i) - 0.5) * 2 * HALF_ARC * radius;
        own.set([radius, cover, shift, drift], i * 4);
      }
      geometry.setAttribute('along', new THREE.BufferAttribute(along, 1));
      geometry.setAttribute('curtain', new THREE.BufferAttribute(own, 4));
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(eye.x, (TOP + BOTTOM) / 2, eye.z);
      mesh.userData.radius = radius;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      scene.add(mesh);
      return mesh;
    });
  }

  // veil: from veilAt; dist: metres from the player to him along the ground
  // gaze: direction of the beam; light: its colour; strength: 1 on patrol, more when he is angry
  update(dt, elapsed, { amount, height }, dist, gaze, light, strength) {
    const k = this.amount === null ? 1 : 1 - Math.exp(-dt * EASE);
    this.amount = (this.amount ?? 0) + (amount - (this.amount ?? 0)) * k;
    this.height = (this.height ?? 0) + (height - (this.height ?? 0)) * k;
    const slowPulse = 0.9 + 0.1 * Math.sin(elapsed * 0.7) * Math.sin(elapsed * 0.31 + 1);
    this.uState.value.set(this.amount, SUNK_TOP + (HIGH_TOP - SUNK_TOP) * this.height, strength * slowPulse, glimpse(elapsed));
    this.uGaze.value.copy(gaze);
    this.uLight.value.copy(light);
    this.uTime.value = elapsed;
    for (const mesh of this.curtains) {
      mesh.visible = this.amount > 0.004;
      // Far ones first, all of them after the Arbiter and before anything see-through that is nearer
      mesh.renderOrder = -10 - Math.abs(dist - mesh.userData.radius) / 20000;
    }
  }

  // How much of him is hidden, 0..1
  get hides() {
    return this.amount * this.height;
  }

  // After a jump (load, respawn): the cloud is there at once
  reset() {
    this.amount = this.height = null;
  }
}
