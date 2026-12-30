import * as THREE from 'three/webgpu';
import { attribute, cos, float, fract, mix, normalView, sin, smoothstep, uniform, vec3 } from 'three/tsl';
import { createGlowTexture } from './glow.js';

const SHOT_SPEED = 520; // Metres per second. Only for show: the pull starts at once
const REEL_TIME = 0.2;
const STOW_TIME = 0.25; // The launcher drops out of view after the rope is in
const HAND = new THREE.Vector3(0.33, -0.205, -0.74); // Launcher, seen from the camera: high enough to show the hand
const LAUNCHER_SIZE = 0.62;
const MUZZLE = 0.12;
const SEGMENTS = 40, SIDES = 6;
const BITS = 18; // Sparks first, then chips of rock
const SPARKS = 8;

const ROCK = new THREE.Color(0x5d6b7d);
const _rock = new THREE.Color();
const _forward = new THREE.Vector3(0, 0, -1);
const _up = new THREE.Vector3(0, 1, 0);

export const flightTime = (distance) => Math.min(0.12, distance / SHOT_SPEED);

// Braided steel up close, with one bright thread wound around it; further away just a thin line
function ropeMaterial(uFlash, uLevel) {
  const along = attribute('along', 'float'), around = attribute('around', 'float');
  const braid = sin(along.mul(95).add(around.mul(12.566))).mul(sin(along.mul(95).sub(around.mul(12.566)))).abs();
  const near = smoothstep(9, 2, along);
  const round = normalView.z.clamp(0, 1).mul(0.75).add(0.25);
  const steel = mix(vec3(0.16, 0.2, 0.24), vec3(0.05, 0.06, 0.075).add(vec3(0.34, 0.38, 0.42).mul(braid)), near);
  const turn = fract(along.mul(2.2).add(around)).sub(0.5).abs();
  const thread = mix(float(0.42), smoothstep(0.13, 0.07, turn), near);
  const pulse = cos(along.mul(0.55)).mul(0.5).add(0.5).mul(uFlash);
  const material = new THREE.MeshBasicNodeMaterial({ fog: false });
  material.colorNode = steel.mul(round).mul(uLevel).add(vec3(0.16, 0.62, 0.8).mul(thread).mul(uFlash.mul(1.6).add(0.75))).add(vec3(0.3, 0.7, 0.85).mul(pulse));
  return material;
}

function part(parent, geometry, material, x, y, z, tilt = 0) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.rotation.x = tilt;
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

// The grappling hook as the player sees it: a launcher in the hand, a rope and a three-pronged claw.
// The claw flies out, bites with sparks, shakes the rope, and is reeled back in after letting go.
export class Hook {
  constructor(scene, light) {
    this.light = light;
    this.state = 'stowed'; // flying, held, slipping, reeling, stowed
    this.age = 0; // In this state
    this.warmUp = 2; // Drawn at size 0 for the first frames, so that the first shot does not wait for shaders
    this.flight = 0;
    this.stow = 1;
    this.anchor = new THREE.Vector3();
    this.tip = new THREE.Vector3();
    this._from = new THREE.Vector3();
    this._hand = new THREE.Vector3();
    this._dir = new THREE.Vector3();
    this._side = new THREE.Vector3();
    this._over = new THREE.Vector3();
    this._point = new THREE.Vector3();
    this._quat = new THREE.Quaternion();
    this._matrix = new THREE.Matrix4();
    this._scale = new THREE.Vector3();

    this.uFlash = uniform(0);
    this._buildRope(scene);

    const steel = light.material({ color: 0xa9b6c4, metalness: 0.35, roughness: 0.4, emissive: 0x2a3a4a });
    const dark = light.material({ color: 0x30343d, roughness: 0.7, metalness: 0.3, emissive: 0x0f1218 });
    const band = new THREE.MeshBasicMaterial({ color: 0x7ce8ff });

    // Tip at the origin, shaft along +z: it flies along -z
    this.claw = new THREE.Group();
    const along = Math.PI / 2;
    part(this.claw, new THREE.ConeGeometry(0.035, 0.2, 4), steel, 0, 0, 0.06, -along);
    part(this.claw, new THREE.CylinderGeometry(0.03, 0.022, 0.3, 6), steel, 0, 0, 0.3, along);
    part(this.claw, new THREE.CylinderGeometry(0.042, 0.042, 0.05, 6), band, 0, 0, 0.24, along);
    this.prongs = [0, 1, 2].map((i) => {
      const spoke = new THREE.Group();
      spoke.rotation.z = (i / 3) * Math.PI * 2;
      const prong = new THREE.Group();
      prong.position.set(0, 0.03, 0.2);
      part(prong, new THREE.BoxGeometry(0.03, 0.2, 0.035), steel, 0, 0.09, 0);
      part(prong, new THREE.ConeGeometry(0.024, 0.2, 4), steel, 0, 0.185, -0.085, -along);
      spoke.add(prong);
      this.claw.add(spoke);
      return prong;
    });
    scene.add(this.claw);

    this.launcher = new THREE.Group();
    part(this.launcher, new THREE.BoxGeometry(0.075, 0.085, 0.2), dark, 0, -0.01, 0.08);
    part(this.launcher, new THREE.CylinderGeometry(0.026, 0.032, 0.2, 8), steel, 0, 0, -0.1, along);
    part(this.launcher, new THREE.CylinderGeometry(0.036, 0.036, 0.018, 8), band, 0, 0, -0.15, along);
    this.reel = part(this.launcher, new THREE.CylinderGeometry(0.055, 0.055, 0.05, 8), steel, -0.055, 0.01, 0.09);
    this.reel.rotation.z = along;
    part(this.launcher, new THREE.BoxGeometry(0.045, 0.16, 0.055), dark, 0, -0.1, 0.13, 0.3);
    scene.add(this.launcher);

    this.flash = new THREE.Sprite(new THREE.SpriteMaterial({
      map: createGlowTexture(), color: 0xbfeeff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    }));
    scene.add(this.flash);

    this.bits = Array.from({ length: BITS }, () => ({ life: 0, size: 0, position: new THREE.Vector3(), velocity: new THREE.Vector3() }));
    this.bitMesh = new THREE.InstancedMesh(new THREE.TetrahedronGeometry(1), new THREE.MeshBasicMaterial(), BITS);
    const spark = new THREE.Color(0xffd08a).multiplyScalar(2);
    this.bits.forEach((_, i) => this.bitMesh.setColorAt(i, i < SPARKS ? spark : ROCK));
    this.bitMesh.frustumCulled = false;
    scene.add(this.bitMesh);
    this.bitAge = Infinity;
    this._show();
  }

  _buildRope(scene) {
    const count = (SEGMENTS + 1) * (SIDES + 1);
    const geometry = new THREE.BufferGeometry();
    const index = [];
    const around = new Float32Array(count);
    for (let i = 0; i <= SEGMENTS; i++) {
      for (let j = 0; j <= SIDES; j++) {
        const v = i * (SIDES + 1) + j;
        around[v] = j / SIDES;
        if (i < SEGMENTS && j < SIDES) index.push(v, v + 1, v + SIDES + 1, v + 1, v + SIDES + 2, v + SIDES + 1);
      }
    }
    geometry.setIndex(index);
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geometry.setAttribute('along', new THREE.BufferAttribute(new Float32Array(count), 1));
    geometry.setAttribute('around', new THREE.BufferAttribute(around, 1));
    this.rope = new THREE.Mesh(geometry, ropeMaterial(this.uFlash, this.light.uLevel));
    this.rope.frustumCulled = false;
    scene.add(this.rope);
  }

  get visible() {
    return this.rope.visible;
  }

  _enter(state) {
    this.state = state;
    this.age = 0;
  }

  // slips: the rock is too soft, and the claw will follow the point given to update()
  fire(anchor, slips) {
    this.anchor.copy(anchor);
    this.slips = slips;
    this.stow = 0;
    this.flight = -1; // Known once the hand is placed
    this.bitAge = Infinity;
    this._enter('flying');
  }

  release() {
    if (this.state === 'stowed' || this.state === 'reeling') return;
    if (this.state === 'flying' && this.flight < 0) return this.reset(); // Let go before it was ever drawn
    this._from.copy(this.tip);
    this._enter('reeling');
  }

  reset() {
    this.stow = 1;
    this.bitAge = Infinity;
    this.uFlash.value = 0;
    this._enter('stowed');
    this._show();
  }

  _show() {
    const out = this.state !== 'stowed';
    this.rope.visible = this.claw.visible = out;
    this.launcher.visible = out || this.stow < 1;
    this.flash.visible = this.uFlash.value > 0.02 && out;
    this.bitMesh.visible = this.bitAge < 1;
  }

  update(dt, camera, slipPoint) {
    if (this.warmUp > 0) {
      this.warmUp--;
      const all = [this.rope, this.claw, this.launcher, this.flash, this.bitMesh];
      for (const object of all) object.visible = this.warmUp > 0;
      for (const object of all) object.scale.setScalar(this.warmUp > 0 ? 1e-6 : 1);
      this.launcher.scale.multiplyScalar(LAUNCHER_SIZE);
      if (this.warmUp > 0 || this.state === 'stowed') return;
    }
    this.age += dt;
    this._updateBits(dt);
    if (this.state === 'stowed') {
      if (this.stow < 1) {
        this.stow = Math.min(1, this.stow + dt / STOW_TIME);
        this._placeLauncher(camera);
      }
      this._show();
      return;
    }
    this._placeLauncher(camera);
    if (this.state === 'flying') {
      if (this.flight < 0) this.flight = flightTime(this._hand.distanceTo(this.anchor));
      this.tip.lerpVectors(this._hand, this.anchor, Math.min(1, this.age / Math.max(this.flight, 0.001)));
      if (this.age >= this.flight) {
        this._enter(this.slips ? 'slipping' : 'held');
        this._bite();
      }
    }
    if (this.state === 'held') this.tip.copy(this.anchor);
    if (this.state === 'slipping') this.tip.copy(slipPoint);
    if (this.state === 'reeling') {
      const t = Math.min(1, this.age / REEL_TIME);
      this.tip.lerpVectors(this._from, this._hand, t * t * (3 - 2 * t));
      if (t === 1) this._enter('stowed');
    }
    this.uFlash.value *= Math.exp(-dt * 9);
    this._placeClaw(camera);
    this._shapeRope();
    this._show();
  }

  _placeLauncher(camera) {
    const kick = this.state === 'flying' || this.state === 'held' || this.state === 'slipping' ? Math.exp(-this.age * 14) * 0.07 : 0;
    this._point.copy(HAND);
    this._point.y -= this.stow * this.stow * 0.5;
    this._point.z += kick;
    this.launcher.position.copy(this._point.applyQuaternion(camera.quaternion).add(camera.position));
    // Points at the claw; back to straight ahead once it is in
    const target = this.state === 'flying' || this.state === 'held' ? this.anchor : this.tip;
    this._dir.subVectors(target, this.launcher.position);
    if (this.state === 'stowed' || this._dir.lengthSq() < 0.5) this._dir.copy(_forward).applyQuaternion(camera.quaternion);
    this._aim(this.launcher, this._dir.normalize());
    this.reel.rotation.x += this.state === 'stowed' ? 0 : 0.5;
    this._hand.copy(this.launcher.position).addScaledVector(this._dir, MUZZLE);
  }

  // -z along dir, without rolling
  _aim(object, dir) {
    this._side.crossVectors(dir, _up);
    if (this._side.lengthSq() < 1e-4) this._side.set(1, 0, 0);
    this._side.normalize();
    this._over.crossVectors(this._side, dir);
    this._matrix.makeBasis(this._side, this._over, this._point.copy(dir).negate());
    object.quaternion.setFromRotationMatrix(this._matrix);
  }

  _placeClaw(camera) {
    this._dir.subVectors(this.tip, this._hand);
    const length = this._dir.length();
    if (length > 0.05) this._aim(this.claw, this._dir.divideScalar(length));
    if (this.state === 'flying') this.claw.quaternion.multiply(this._quat.setFromAxisAngle(_forward, this.age * 30));
    this.claw.position.copy(this.tip);
    // Larger when far away, or it could not be seen; small enough to fit the launcher when it comes home
    const distance = this.tip.distanceTo(camera.position);
    this.claw.scale.setScalar(0.35 + Math.min(1, distance / 6) * (0.9 + distance / 32));
    // Swept back in flight, thrown forward into the rock
    const bite = this.state === 'held' || this.state === 'slipping' ? 1 - Math.exp(-this.age * 45) : 0;
    for (const prong of this.prongs) prong.rotation.x = 0.95 - 1.15 * bite;
    this.flash.position.copy(this.tip).addScaledVector(this._dir, -0.3);
    this.flash.scale.setScalar(this.uFlash.value * (0.8 + distance * 0.11));
  }

  _shapeRope() {
    const { position, normal, along } = this.rope.geometry.attributes;
    const start = this._hand;
    // Tied to the end of the shaft
    this._point.set(0, 0, 0.44 * this.claw.scale.x).applyQuaternion(this.claw.quaternion).add(this.tip);
    this._dir.subVectors(this._point, start);
    const length = Math.max(0.01, this._dir.length());
    this._dir.divideScalar(length);
    this._side.crossVectors(this._dir, _up);
    if (this._side.lengthSq() < 1e-4) this._side.set(1, 0, 0);
    this._side.normalize();
    this._over.crossVectors(this._side, this._dir);
    // Loose coils in flight, a hard shake when it catches, slack when it comes off
    const loose = this.state === 'flying' ? 1 : this.state === 'held' ? Math.exp(-this.age * 22) : 0;
    const coil = Math.min(0.5, length * 0.011) * loose;
    const shake = this.state === 'held' ? Math.min(0.3, length * 0.009) * Math.exp(-this.age * 7) * Math.sin(this.age * 95) : 0;
    const slack = this.state === 'slipping' ? Math.min(1, Math.max(0, this.age - 0.08) * 3) : this.state === 'reeling' ? 0.6 * (1 - this.age / REEL_TIME) : 0;
    const sag = length * 0.09 * Math.max(0, slack);
    let v = 0;
    for (let i = 0; i <= SEGMENTS; i++) {
      const t = (i / SEGMENTS) ** 1.6; // Finer near the hand, where it is seen best
      const belly = Math.sin(Math.PI * t);
      const turn = t * 10 - this.age * 40;
      const right = coil * belly * Math.cos(turn) + slack * belly * length * 0.02 * Math.sin(t * 9 + this.age * 14);
      const above = coil * belly * Math.sin(turn) + shake * Math.sin(Math.PI * 2 * t) - sag * belly;
      const cx = start.x + this._dir.x * length * t + this._side.x * right + this._over.x * above;
      const cy = start.y + this._dir.y * length * t + this._side.y * right + this._over.y * above;
      const cz = start.z + this._dir.z * length * t + this._side.z * right + this._over.z * above;
      const radius = 0.009 + 0.0011 * length * t; // Never thinner than a pixel or so
      for (let j = 0; j <= SIDES; j++, v++) {
        const a = (j / SIDES) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
        const nx = this._side.x * c + this._over.x * s, ny = this._side.y * c + this._over.y * s, nz = this._side.z * c + this._over.z * s;
        normal.setXYZ(v, nx, ny, nz);
        position.setXYZ(v, cx + nx * radius, cy + ny * radius, cz + nz * radius);
        along.setX(v, length * t);
      }
    }
    position.needsUpdate = normal.needsUpdate = along.needsUpdate = true;
  }

  _bite() {
    this.uFlash.value = this.slips ? 0.35 : 1;
    this.bitAge = 0;
    const distance = this._hand.distanceTo(this.anchor);
    const size = 1 + distance / 14;
    this._dir.subVectors(this._hand, this.anchor).normalize();
    const rock = _rock.copy(ROCK).multiply(this.light.level);
    this.bits.forEach((bit, i) => {
      const spark = i < SPARKS;
      if (!spark) this.bitMesh.setColorAt(i, rock);
      bit.life = spark ? 0.15 + Math.random() * 0.2 : 0.5 + Math.random() * 0.4;
      bit.size = (spark ? 0.014 : 0.025 + Math.random() * 0.04) * size;
      bit.position.copy(this.anchor).addScaledVector(this._dir, 0.1);
      bit.velocity.randomDirection().multiplyScalar(spark ? 9 : 3.5).addScaledVector(this._dir, spark ? 5 : 2.5);
    });
    this.bitMesh.instanceColor.needsUpdate = true;
  }

  _updateBits(dt) {
    if (this.bitAge >= 1) return;
    this.bitAge += dt;
    this.bits.forEach((bit, i) => {
      const left = Math.max(0, 1 - (this.bitAge / bit.life) ** 2);
      bit.velocity.y -= 14 * dt;
      bit.position.addScaledVector(bit.velocity, dt);
      if (i < SPARKS) {
        // Streaks along their way
        this._quat.setFromUnitVectors(_up, this._point.copy(bit.velocity).normalize());
        this._scale.set(bit.size * left, bit.size * left * 6, bit.size * left);
      } else {
        this._quat.setFromAxisAngle(_up, this.bitAge * 11 + i);
        this._scale.setScalar(bit.size * left);
      }
      this.bitMesh.setMatrixAt(i, this._matrix.compose(bit.position, this._quat, this._scale));
    });
    this.bitMesh.instanceMatrix.needsUpdate = true;
  }
}
