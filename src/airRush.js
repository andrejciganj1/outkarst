import * as THREE from 'three/webgpu';
import { attribute, cross, float, length, mod, normalize, smoothstep, uniform, varying, vec3 } from 'three/tsl';

const RUSH_FROM = 12; // m/s downwards: a fall of about 3m. A jump lands at 8.8
const RUSH_FULL = 85; // About 165m
const COUNT = 420;
const BOX = 36; // Metres. The streaks repeat in a box around the camera

// How hard the air rushes past, 0..1
export function airRush(speed) {
  return Math.max(0, Math.min(1, (speed - RUSH_FROM) / (RUSH_FULL - RUSH_FROM)));
}

// Dust that hangs still in the air and is drawn out into lines as the player falls past it
export class AirStreaks {
  constructor(scene) {
    const seeds = new Float32Array(COUNT * 12);
    const corners = new Float32Array(COUNT * 12); // Side, end, and a brightness per streak
    const index = [];
    for (let i = 0; i < COUNT; i++) {
      const seed = [Math.random() * BOX, Math.random() * BOX, Math.random() * BOX];
      const bright = 0.35 + 0.65 * Math.random();
      [[-1, 0], [1, 0], [-1, 1], [1, 1]].forEach(([side, end], k) => {
        seeds.set(seed, (i * 4 + k) * 3);
        corners.set([side, end, bright], (i * 4 + k) * 3);
      });
      const v = i * 4;
      index.push(v, v + 1, v + 2, v + 2, v + 1, v + 3);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(seeds, 3));
    geometry.setAttribute('corner', new THREE.BufferAttribute(corners, 3));
    geometry.setIndex(index);

    this.uOffset = uniform(new THREE.Vector3());
    this.uDir = uniform(new THREE.Vector3(0, -1, 0));
    this.uLength = uniform(1);
    this.uOpacity = uniform(0);

    const corner = attribute('corner', 'vec3');
    const half = BOX / 2;
    const middle = mod(attribute('position', 'vec3').sub(this.uOffset), vec3(BOX)).sub(half); // Relative to the camera
    const point = middle.add(this.uDir.mul(corner.y.sub(0.5).mul(this.uLength)));
    const side = normalize(cross(this.uDir, point).add(vec3(0.0001, 0, 0)));
    const distance = length(middle);
    const width = float(0.006).add(distance.mul(0.0011)); // Never thinner than about a pixel

    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false });
    material.positionNode = point.add(side.mul(corner.x).mul(width));
    material.colorNode = vec3(0.72, 0.8, 0.92);
    // Fades towards the edge of the box, close to the eyes and at both ends
    const ends = corner.y.mul(float(1).sub(corner.y)).mul(4);
    const reach = smoothstep(half, half * 0.5, distance).mul(smoothstep(1.2, 3.5, distance));
    material.opacityNode = varying(reach.mul(corner.z).mul(this.uOpacity)).mul(ends);

    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  update(cameraPosition, velocity, rush) {
    this.mesh.visible = rush > 0.02;
    if (!this.mesh.visible) return;
    this.mesh.position.copy(cameraPosition);
    this.uOffset.value.set(cameraPosition.x % BOX, cameraPosition.y % BOX, cameraPosition.z % BOX);
    const speed = velocity.length();
    if (speed > 1) this.uDir.value.copy(velocity).divideScalar(speed);
    this.uLength.value = 0.4 + 4.6 * rush;
    this.uOpacity.value = Math.min(0.38, rush * 0.9);
  }
}
