import * as THREE from 'three/webgpu';
import {
  cameraNear, cameraViewMatrix, float, length, mix, normalView, positionView, positionViewDirection, reflect, smoothstep as smoothstepNode, uniform, vec3, vec4,
} from 'three/tsl';
import { CRYSTAL_POWER, CRYSTAL_REACH, setCrystalLight } from './crystals.js';
import { PULSAR_DIR } from './haze.js';
import { regionTint, sampleColumnContext, sampleWorldDensityWithColumn } from './terrainMath.js';

// The light on what the player holds. In caves the rock knows how much daylight and crystal light reaches it (caveLight
// in gpuTerrain.js); this finds the same for the player's head, a ray per frame, and gives it to the picks and the hook.

const SKY_RAYS = 17;
const MAX_CRYSTALS = 4; // The strongest ones around the player
const JUMP = 25; // Metres in one frame: a load or respawn, so look around at once
const EASE = 6;
const OWN_LIGHT = 0.16; // Of the light tools have of their own outside: enough to make them out in the dark, like the rock

export const TORCH_DECAY = 1.3;
const TORCH = 5; // Most light the flashlight throws on a tool: it is made to reach far, and a hand's breadth away it would be blinding
const CLOSE = 0.6; // Metres from the eye. Nearer than this, tools are not cut off by the camera's near plane

const smoothstep = THREE.MathUtils.smoothstep;

const RAYS = Array.from({ length: SKY_RAYS }, (_, k) => {
  const up = 0.12 + 0.86 * (k + 0.5) / SKY_RAYS, a = k * 2.39996, flat = Math.sqrt(1 - up * up);
  return { x: Math.cos(a) * flat, y: up, z: Math.sin(a) * flat, weight: up + 0.12 };
});
const SUN = { x: PULSAR_DIR[0], y: PULSAR_DIR[1], z: PULSAR_DIR[2] };
const ALL_WEIGHT = RAYS.reduce((sum, ray) => sum + ray.weight, 0);

// Metres of open air from p towards dir, up to far; Infinity if that leads out to the sky
function openAir(p, dir, far) {
  for (let t = 1.5; t < far;) {
    const x = p.x + dir.x * t, y = p.y + dir.y * t, z = p.z + dir.z * t;
    const col = sampleColumnContext(x, z);
    if (y - col.macroY > col.top + 6) return Infinity;
    if (sampleWorldDensityWithColumn(x, y, z, col) > 0) return t;
    t += Math.max(4, Math.min(t * 0.12, 10));
  }
  return far;
}

export class CaveProbe {
  // crystals: { x, y, z, size } (caveCrystals)
  constructor(crystals) {
    this.crystals = crystals;
    this.day = 1; // Daylight from the whole sky, 0..1
    this.sun = 1; // Straight from the pulsar
    this.glow = 0; // From the crystals, as on rock that faces them
    this.toCrystals = new THREE.Vector3(0, 1, 0);
    this._at = new THREE.Vector3(Infinity, 0, 0); // Where the player was in the last frame
    this._from = new THREE.Vector3(); // Where this round of rays starts
    this._steps = null;
    this._target = { day: 1, sun: 1, glow: 0, dir: new THREE.Vector3(0, 1, 0) };
  }

  update(dt, eye) {
    const jumped = !(this._at.distanceTo(eye) < JUMP);
    this._at.copy(eye);
    if (jumped) this._steps = null;
    this._steps ??= this._look(eye);
    if (jumped) while (!this._steps.next().done);
    else if (!this._steps.next().done) { this._ease(dt); return; }
    this._steps = null;
    this._ease(jumped ? Infinity : dt);
  }

  _ease(dt) {
    const k = 1 - Math.exp(-dt * EASE), target = this._target;
    this.day += (target.day - this.day) * k;
    this.sun += (target.sun - this.sun) * k;
    this.glow += (target.glow - this.glow) * k;
    this.toCrystals.lerp(target.dir, k);
    if (this.toCrystals.lengthSq() < 1e-4) this.toCrystals.copy(target.dir);
    this.toCrystals.normalize();
  }

  // One round of rays, a step each
  *_look(eye) {
    const from = this._from.copy(eye), target = this._target;
    // The same border as the rock
    const inCaves = smoothstep(regionTint(from.x, from.z).caves, 0.25, 0.42);
    if (inCaves <= 0) {
      target.day = target.sun = 1;
      target.glow = 0;
      return;
    }
    let sky = 0;
    for (const ray of RAYS) {
      if (openAir(from, ray, 260) === Infinity) sky += ray.weight;
      yield;
    }
    const day = Math.min(1, 1.2 * sky / ALL_WEIGHT);
    const sun = openAir(from, SUN, 300) === Infinity ? 1 : 0;
    yield;

    const near = [];
    for (const { x, y, z, size } of this.crystals) {
      const to = { x: x - from.x, y: y + 6 * Math.sqrt(size) - from.y, z: z - from.z };
      const d = Math.hypot(to.x, to.y, to.z), share = d / CRYSTAL_REACH;
      if (share >= 1) continue;
      near.push({ x: to.x / d, y: to.y / d, z: to.z / d, d, strength: size * (1 - share * share) ** 2 / (1 + d * d / 320) });
    }
    near.sort((a, b) => b.strength - a.strength);
    const sum = { x: 0, y: 0, z: 0 };
    let glow = 0;
    for (const c of near.slice(0, MAX_CRYSTALS)) {
      if (c.d > 6 && openAir(from, c, c.d - 4) < c.d - 4) { yield; continue; }
      glow += c.strength;
      for (const axis of ['x', 'y', 'z']) sum[axis] += c[axis] * c.strength;
      yield;
    }
    target.day = 1 + (day - 1) * inCaves;
    target.sun = 1 + (sun - 1) * inCaves;
    target.glow = Math.min(1, glow) * inCaves;
    if (glow > 0) target.dir.copy(sum).normalize();
  }
}

// The camera cuts off everything nearer than its near plane, which would slice arms and handles open. Up to CLOSE their
// depth is squeezed into what is left in front of it, so they stay whole and in front of the rock.
const nearSafe = (Kind) => class extends Kind {
  customProgramCacheKey() {
    return `${super.customProgramCacheKey()}near`; // Or a plain one could get its shader
  }

  setupPosition(builder) {
    const clip = super.setupPosition(builder), { w } = clip;
    // Behind the eye it has to stay in proportion to w, or triangles that reach there are cut where they should not be
    const start = 0.2, slope = cameraNear.div(CLOSE).oneMinus().sub(start).div(CLOSE);
    const squeezed = w.mul(w.max(0).mul(slope).add(start));
    return vec4(clip.xy, w.lessThan(CLOSE).select(squeezed, clip.z), w);
  }
};
const ToolMaterial = nearSafe(THREE.MeshStandardNodeMaterial);
export const ToolGlow = nearSafe(THREE.MeshBasicNodeMaterial); // For their lamps

export class ToolLight {
  constructor(crystals = []) {
    this.probe = new CaveProbe(crystals);
    this.level = new THREE.Color(1, 1, 1); // For what has no lighting of its own, such as chips: a factor on its colour
    this._uDay = uniform(1);
    this._uSun = uniform(1);
    this._uGlow = uniform(new THREE.Color(0, 0, 0));
    this._uDir = uniform(this.probe.toCrystals);
    this.uLevel = uniform(this.level);
    this._uTorch = uniform(0);
  }

  // Needs receiveShadow on its meshes: without it three asks neither the pulsar's shade nor the Arbiter's shadow
  // surface: nodes for what a plain colour cannot show: color, normal (in view space), roughness, metalness, ao, and
  // shine: how much of the sky and the ground it mirrors
  material({ color = 0xffffff, emissive = 0, surface = null, ...rest }) {
    const material = new ToolMaterial({ color, flatShading: !surface, ...rest });
    const own = new THREE.Color(emissive), plain = new THREE.Color(color);
    const albedo = surface?.color ?? vec3(plain.r, plain.g, plain.b);
    const normal = surface?.normal ?? normalView, ao = surface?.ao ?? float(1);
    const inView = (v) => cameraViewMatrix.mul(vec4(v, 0)).xyz;
    const facing = normal.dot(inView(this._uDir)).mul(0.4).add(0.6); // The lit walls all around throw some of it back
    const ownLight = this._uDay.mul(1 - OWN_LIGHT).add(OWN_LIGHT);
    material.aoNode = this._uDay.mul(ao);
    material.userData.pulsarShade = float(this._uSun); // Read by the pulsar's light (sky.js)
    material.userData.torchShade = length(positionView).pow(TORCH_DECAY).mul(TORCH).div(this._uTorch.max(1)).min(1); // Read by the flashlight
    let emitted = vec3(own.r, own.g, own.b).mul(ownLight).mul(ao).add(albedo.mul(this._uGlow).mul(facing).mul(ao));
    if (surface) {
      material.colorNode = albedo;
      material.normalNode = normal;
      if (surface.roughness) material.roughnessNode = surface.roughness;
      if (surface.metalness) material.metalnessNode = surface.metalness;
      emitted = emitted.add(albedo.mul(ownLight).mul(ao).mul(0.1));
      if (surface.shine) {
        const up = reflect(positionViewDirection.negate(), normal).dot(inView(vec3(0, 1, 0)));
        const sky = mix(vec3(0.1, 0.065, 0.05), vec3(0.34, 0.42, 0.6), smoothstepNode(-0.25, 0.35, up)).mul(ownLight);
        emitted = emitted.add(sky.add(vec3(this._uGlow).mul(up.mul(0.3).add(0.5))).mul(surface.shine).mul(ao));
      }
      if (surface.light) emitted = emitted.add(surface.light);
    }
    material.emissiveNode = emitted;
    return material;
  }

  // torch: how strong the flashlight is, 0 when off
  update(dt, eye, torch) {
    const { probe } = this;
    probe.update(dt, eye);
    this._uDay.value = probe.day;
    this._uSun.value = probe.sun;
    this._uTorch.value = torch;
    const glow = setCrystalLight(this._uGlow.value, eye.z).multiplyScalar(probe.glow * CRYSTAL_POWER);
    const base = Math.max(OWN_LIGHT + (1 - OWN_LIGHT) * probe.day, torch > 0 ? 0.75 : 0);
    this.level.setRGB(Math.min(1, base + glow.r * 0.6), Math.min(1, base + glow.g * 0.6), Math.min(1, base + glow.b * 0.6));
  }
}
