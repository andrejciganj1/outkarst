import * as THREE from 'three/webgpu';

const DURATION = 0.7;
const HOLD = 0.09; // The hook bites for a moment before the rock gives way
const CHIPS = 9;
const COLORS = { rock: 0x6b3423, sand: 0xa89880 };

// The hook failing in soft canyon rock or sand: it bites, breaks out with some rubble, and falls back
export class HookSlip {
  constructor(scene, light) {
    this.light = light;
    this.time = 0;
    this.point = new THREE.Vector3(); // Where the hook is now
    const geometry = new THREE.TetrahedronGeometry(1, 0);
    this.material = new THREE.MeshBasicMaterial();
    this.chips = Array.from({ length: CHIPS }, () => {
      const mesh = new THREE.Mesh(geometry, this.material);
      mesh.visible = false;
      scene.add(mesh);
      return { mesh, velocity: new THREE.Vector3() };
    });
    this._drift = new THREE.Vector3();
  }

  get active() {
    return this.time > 0;
  }

  start(anchor, from, ground, flight = 0) {
    this.material.color.set(COLORS[ground]).multiply(this.light.level);
    this.time = DURATION + flight; // It has to get there first
    this.point.copy(anchor);
    this._drift.copy(from).sub(anchor);
    const distance = this._drift.length() || 1;
    this._drift.divideScalar(distance);
    for (const { mesh, velocity } of this.chips) {
      // Bigger when further away, or they could not be seen
      mesh.scale.setScalar((0.06 + Math.random() * 0.12) * (1 + distance / 25));
      mesh.position.copy(anchor);
      mesh.rotation.set(Math.random() * 6, Math.random() * 6, 0);
      velocity.set(Math.random() - 0.5, Math.random() * 0.8, Math.random() - 0.5).multiplyScalar(5).addScaledVector(this._drift, 3);
    }
  }

  update(dt) {
    if (!this.active) return;
    this.time = Math.max(0, this.time - dt);
    const loose = DURATION - HOLD - this.time;
    if (loose > 0) {
      this.point.addScaledVector(this._drift, 9 * dt);
      this.point.y -= 16 * loose * dt;
    }
    for (const { mesh, velocity } of this.chips) {
      mesh.visible = loose > 0 && this.active;
      if (loose <= 0) continue;
      velocity.y -= 16 * dt;
      mesh.position.addScaledVector(velocity, dt);
      mesh.rotation.x += dt * 9;
    }
  }

  stop() {
    this.time = 0;
    for (const { mesh } of this.chips) mesh.visible = false;
  }
}
