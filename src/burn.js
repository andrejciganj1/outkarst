import * as THREE from 'three/webgpu';
import { attribute, cameraProjectionMatrix, cameraViewMatrix, float, max, smoothstep, uniform, uniformArray, varying, vec3, vec4, wgslFn } from 'three/tsl';
import { findTopSurfaceY } from './terrainMath.js';

// The ground where the Arbiter looks: glowing veins in the rock (drawn by the terrain material), a trail that cools
// behind the beam, embers and smoke. Only for show: the beam itself decides who is caught.

const SEGMENTS = 10; // The trail is a chain of straight pieces, a = start and b = end
const segA = Array.from({ length: SEGMENTS }, () => new THREE.Vector4(0, -1e5, 0, -1e3)); // w: when the beam left it
const segB = Array.from({ length: SEGMENTS }, () => new THREE.Vector4(0, -1e5, 0, 0));
const uA = uniformArray(segA, 'vec4');
const uB = uniformArray(segB, 'vec4');
const uTime = uniform(0);
const uRadius = uniform(150);
const uPower = uniform(1);

const segment = wgslFn(/* wgsl */ `
  fn burnSegment(p: vec3<f32>, a: vec4<f32>, b: vec4<f32>, time: f32, radius: f32) -> vec2<f32> {
    let ab = b.xyz - a.xyz;
    let t = clamp(dot(p - a.xyz, ab) / max(dot(ab, ab), 1.0), 0.0, 1.0);
    let near = 1.0 - smoothstep(radius * 0.12, radius * 0.62, length(p - a.xyz - ab * t));
    let age = max(time - a.w, 0.0);
    return near * vec2<f32>(exp(-age / 2.6), exp(-age / 9.0));
  }
`);
const veins = wgslFn(/* wgsl */ `
  fn burnVeins(p: vec3<f32>, heat: f32, time: f32) -> f32 {
    let q = p * vec3<f32>(0.055, 0.08, 0.055);
    let w = sin(q.x * 2.1 + 1.7 * sin(q.z * 1.3 + q.y)) + sin(q.z * 2.3 + 1.9 * sin(q.x * 1.1 - q.y * 1.4)) + 0.6 * sin((q.x + q.z) * 5.3 + 2.0 * sin(q.x * 3.1));
    let line = 1.0 - smoothstep(0.0, 0.16 + 0.5 * heat * heat, abs(w));
    let flicker = 0.82 + 0.18 * sin(time * 7.0 + w * 9.0 + p.x * 0.1);
    return (line * 1.1 + 0.34 * heat) * heat * flicker;
  }
`);

// For the terrain material: x = glow, y = how much the rock is charred
export function burnAt(position) {
  let sum = segment(position, uA.element(0), uB.element(0), uTime, uRadius);
  for (let i = 1; i < SEGMENTS; i++) sum = max(sum, segment(position, uA.element(i), uB.element(i), uTime, uRadius));
  const burn = sum.toVar('burnValue');
  return { glow: veins(position, burn.x, uTime).mul(uPower), char: burn.y };
}
export const burnColor = (glow) => vec3(2.6, 0.62, 0.10).mul(glow);

// A pool of round billboards, moved on the CPU. fade: metres from the camera at which they start to show, and show in full
export class Particles {
  constructor(scene, count, blending, fade = [6, 60]) {
    this.count = count;
    this.next = 0;
    this.items = Array.from({ length: count }, () => ({ life: 0, age: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 1, grow: 0, r: 1, g: 1, b: 1, alpha: 1, cool: 1 }));
    const geometry = new THREE.InstancedBufferGeometry();
    // Eight corners around the round puff: a square has a fifth more to shade, all of it empty
    const disc = new THREE.CircleGeometry(0.5 / Math.cos(Math.PI / 8), 8);
    geometry.setIndex(disc.index);
    geometry.setAttribute('position', disc.attributes.position);
    this.place = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.color = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('place', this.place);
    geometry.setAttribute('tint', this.color);
    geometry.instanceCount = count;
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending, fog: false });
    const place = attribute('place', 'vec4');
    const view = cameraViewMatrix.mul(vec4(place.xyz, 1)).xyz;
    material.vertexNode = cameraProjectionMatrix.mul(vec4(view.add(vec3(attribute('position', 'vec3').xy.mul(place.w), 0)), 1));
    const tint = varying(attribute('tint', 'vec4'));
    const r = varying(attribute('position', 'vec3').xy).length().mul(2);
    material.colorNode = tint.xyz;
    material.opacityNode = float(1).sub(smoothstep(0.1, 1, r)).mul(tint.w).mul(smoothstep(fade[0], fade[1], varying(view.z.negate())));
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  spawn(values) {
    Object.assign(this.items[this.next], { age: 0 }, values);
    this.next = (this.next + 1) % this.count;
  }

  update(dt) {
    let alive = false;
    this.items.forEach((p, i) => {
      p.age += dt;
      const t = p.life > 0 ? p.age / p.life : 1;
      if (t >= 1) { this.place.setW(i, 0); return; }
      alive = true;
      p.x += (p.vx + Math.sin(p.age * 2.3 + i) * p.vy * 0.25) * dt;
      p.y += p.vy * dt;
      p.z += (p.vz + Math.cos(p.age * 1.9 + i * 2) * p.vy * 0.25) * dt;
      this.place.setXYZW(i, p.x, p.y, p.z, p.size + p.grow * p.age);
      const light = 1 + (p.cool - 1) * Math.min(1, t * 1.6); // cool: what is left of its colour in the end
      this.color.setXYZW(i, p.r * light, p.g * light, p.b * light, p.alpha * Math.min(1, t * 6) * (1 - t));
    });
    this.mesh.visible = alive;
    this.place.needsUpdate = this.color.needsUpdate = alive;
  }
}

const SHOW_RANGE = 2600; // Embers are too small to see from further away
const SMOKE_RANGE = 6000;

export class BurningGround {
  constructor(scene) {
    this.embers = new Particles(scene, 150, THREE.AdditiveBlending);
    this.smoke = new Particles(scene, 140, THREE.NormalBlending);
    this.current = 0;
    this.owed = 0;
    this.owedSmoke = 0;
    this.last = new THREE.Vector3(0, -1e5, 0);
  }

  // spot: where the beam meets the ground; radius: of the beam there; power: 1 on patrol, more when hunting
  update(dt, elapsed, spot, radius, power, playerPos) {
    uTime.value = elapsed;
    uRadius.value = radius;
    uPower.value = power;
    const a = segA[this.current], b = segB[this.current];
    const jump = this.last.distanceTo(spot) > radius * 1.5; // The beam slipped over an edge
    if (jump || Math.hypot(spot.x - a.x, spot.y - a.y, spot.z - a.z) > radius * 1.4) {
      this.current = (this.current + 1) % SEGMENTS;
      const from = jump ? spot : b;
      segA[this.current].set(from.x, from.y, from.z, elapsed);
      segB[this.current].set(spot.x, spot.y, spot.z, 0);
    } else {
      b.set(spot.x, spot.y, spot.z, 0);
      a.w = elapsed;
    }
    this.last.copy(spot);

    const away = Math.hypot(spot.x - playerPos.x, spot.z - playerPos.z);
    if (dt > 0 && away < SMOKE_RANGE) {
      if (away < SHOW_RANGE) this.owed = Math.min(6, this.owed + dt * 42 * power);
      this.owedSmoke = Math.min(2, this.owedSmoke + dt * 18);
      const around = (reach) => {
        const angle = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * radius * reach;
        const x = spot.x + Math.cos(angle) * d, z = spot.z + Math.sin(angle) * d;
        return { x, z, y: findTopSurfaceY(x, z) };
      };
      for (; this.owed >= 1; this.owed--) {
        const heat = Math.random();
        this.embers.spawn({
          ...around(0.6), life: 1.6 + Math.random() * 2.6, vx: 3 + Math.random() * 5, vy: 9 + Math.random() * 20, vz: (Math.random() - 0.5) * 6,
          size: 0.7 + Math.random() * 1.7, grow: 0, r: 2.4, g: 0.5 + heat * 0.7, b: 0.08 + heat * 0.2, alpha: 1,
        });
      }
      for (; this.owedSmoke >= 1; this.owedSmoke--) {
        const at = around(0.25); // The beam crosses hundreds of metres a second, so few large puffs have to make one trail...
        at.y = Math.max(at.y, spot.y - 12); // ...level with what burns, not down in the canyon beside it
        this.smoke.spawn({
          // Lit by his fire below, dark above, so that it shows against rock as well as the sky
          ...at, life: 6 + Math.random() * 3, vx: 6 + Math.random() * 5, vy: 24 + Math.random() * 22, vz: (Math.random() - 0.5) * 6,
          size: 55, grow: 24, r: 0.55, g: 0.25, b: 0.12, alpha: 0.95, cool: 0.07,
        });
      }
    }
    this.embers.update(dt);
    this.smoke.update(dt);
  }
}
