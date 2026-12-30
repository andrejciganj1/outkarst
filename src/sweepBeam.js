import * as THREE from 'three/webgpu';
import { segmentDistance } from './bolts.js';
import { createGlowTexture } from './glow.js';
import { createBeamGeometry, createBeamMaterial } from './towers.js';

// The beam of a Fork: it comes down beside the player and creeps towards them, slower than they walk and turning
// slowly. Whoever keeps moving stays ahead of it; it goes on until they are behind something.
const HIT_RADIUS = 1.2;
const BODY = [0.2, 0.9]; // Heights above the feet that it hits, besides the head
const RISE_SPEED = 9; // Metres per second that it follows the player up and down
const AIM_HEIGHT = 0.3;
const COLOR = 0xa4ff28;
const _to = new THREE.Vector3();
const _body = new THREE.Vector3();
let _geometry = null, _glow = null;

export class SweepBeam {
  constructor(scene) {
    this.on = false;
    this.lands = false; // Whether it meets rock at all
    this.aim = new THREE.Vector3(); // The place on the ground it goes over
    this.heading = 0; // Which way that moves, as an angle in the ground plane
    this.from = new THREE.Vector3();
    this.end = new THREE.Vector3(); // Where it meets rock
    const { material, beam } = createBeamMaterial();
    this.beam = beam;
    beam.color.value.setHex(COLOR);
    this.mesh = new THREE.Mesh(_geometry ??= createBeamGeometry(), material);
    this.mesh.frustumCulled = false; // Its shape is only known to the shader
    this.mesh.onBeforeRender = (_renderer, _scene, camera) => {
      beam.from.value.copy(this.from).applyMatrix4(camera.matrixWorldInverse);
      beam.to.value.copy(this.end).applyMatrix4(camera.matrixWorldInverse);
    };
    this.glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: _glow ??= createGlowTexture(), color: COLOR, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    }));
    scene.add(this.mesh, this.glow);
    this.hide();
  }

  hide() {
    this.on = this.mesh.visible = this.glow.visible = false;
  }

  // Beside the player as seen from the tower, on the side they are moving away from. Further out than the tower's line to
  // the player it would pass over them at once
  place(from, feet, velocity, rules, side) {
    const dx = feet.x - from.x, dz = feet.z - from.z, away = Math.hypot(dx, dz) || 1;
    const across = (-velocity.x * dz + velocity.z * dx) / away;
    const s = Math.abs(across) > 1.5 ? -Math.sign(across) : side;
    this.from.copy(from);
    this.aim.set(feet.x - (s * dz * rules.start) / away, feet.y + AIM_HEIGHT, feet.z + (s * dx * rules.start) / away);
    this.heading = Math.atan2(feet.z - this.aim.z, feet.x - this.aim.x);
  }

  // Creeps on towards the player's feet
  move(dt, feet, rules) {
    const dx = feet.x - this.aim.x, dz = feet.z - this.aim.z;
    const turn = Math.atan2(dz, dx) - this.heading;
    const short = Math.atan2(Math.sin(turn), Math.cos(turn));
    this.heading += Math.max(-rules.turnRate * dt, Math.min(rules.turnRate * dt, short));
    this.aim.x += Math.cos(this.heading) * rules.speed * dt;
    this.aim.z += Math.sin(this.heading) * rules.speed * dt;
    const rise = feet.y + AIM_HEIGHT - this.aim.y;
    this.aim.y += Math.max(-RISE_SPEED * dt, Math.min(RISE_SPEED * dt, rise));
  }

  // free(from, dir, max): metres until rock, or Infinity
  trace(free, reach) {
    const dir = _to.subVectors(this.aim, this.from).normalize().clone();
    const distance = free(this.from, dir, reach);
    this.lands = distance < reach;
    this.end.copy(this.from).addScaledVector(dir, Math.min(reach, distance));
  }

  draw(radius, opacity, eye) {
    this.beam.radius.value = radius;
    this.beam.opacity.value = opacity;
    this.mesh.visible = this.glow.visible = true;
    const away = this.end.distanceTo(eye);
    this.glow.position.copy(this.end).lerp(eye, Math.min(0.5, 1.5 / Math.max(away, 0.01))); // In front of the rock it lights
    this.glow.scale.setScalar(Math.max(radius * 9, away * 0.012));
    this.glow.material.opacity = opacity * Math.min(1, away / 6);
  }

  // Metres between the beam and the player's body
  distance(feet, head) {
    let nearest = segmentDistance(head, this.from, this.end);
    for (const height of BODY) nearest = Math.min(nearest, segmentDistance(_body.copy(feet).setY(Math.min(feet.y + height, head.y)), this.from, this.end));
    return nearest;
  }

  hits(distance) {
    return distance < HIT_RADIUS;
  }
}
