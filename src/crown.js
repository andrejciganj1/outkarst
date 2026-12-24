import * as THREE from 'three/webgpu';
import { attribute, positionLocal, pow, uniform, vec3 } from 'three/tsl';
import { addHaze } from './haze.js';

// The Arbiter's spikes. They float around the core and lean where it looks, each with its own delay, so a turn of the
// gaze runs through them like raised hackles. When it finds someone they fold forward into a cage around the beam.
const COUNT = 26;
const CORE_REACH = 175; // Metres from the centre to the foot of a spike at rest
const OPENING_RADIUS = 152; // The feet in front stand around the opening, not over it
const CAGE_RADIUS = 225;

const _q = new THREE.Quaternion();
const _turn = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _rest = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _matrix = new THREE.Matrix4();
const _z = new THREE.Vector3(0, 0, 1);

// Shared by all crowns: each has its own heat, read from its mesh when it is drawn
let _geometry = null;
const _materials = {};

function spikeGeometry() {
  const geometry = new THREE.ConeGeometry(1, 1, 4);
  geometry.translate(0, 0.5, 0);
  geometry.rotateX(Math.PI / 2); // Foot at 0, tip at z = 1
  geometry.setAttribute('along', new THREE.BufferAttribute(Float32Array.from(geometry.attributes.position.array.filter((_, i) => i % 3 === 2)), 1));
  return geometry;
}

function spikeMaterial(haze) {
  const material = new THREE.MeshStandardNodeMaterial({ color: 0x0c0d13, roughness: 0.38, metalness: 0.6, flatShading: true, fog: false });
  const heat = uniform(new THREE.Color()).onObjectUpdate(({ object }) => object.userData.heat);
  material.emissiveNode = heat.mul(pow(attribute('along', 'float'), 2.2)).add(vec3(0.004, 0.005, 0.008));
  material.positionNode = positionLocal;
  return haze ? addHaze(material) : material;
}

export class Crown {
  // haze: for the small crowns on the towers, which stand in it; reach: length of the spikes, 1 for the Arbiter's
  constructor(parent, { haze = false, reach = 1 } = {}) {
    _geometry ??= spikeGeometry();
    const material = _materials[haze] ??= spikeMaterial(haze);
    this.heat = new THREE.Color(0x000000);
    this.mesh = new THREE.InstancedMesh(_geometry, material, COUNT);
    this.mesh.userData.heat = this.heat;
    this.mesh.frustumCulled = false;
    parent.add(this.mesh);

    this.spikes = Array.from({ length: COUNT }, (_, i) => {
      const t = (i + 0.5) / COUNT;
      return {
        // Spread from just around the gaze to behind it; those in front are the longest, so the outline points
        theta: 0.6 + 1.32 * t ** 1.25,
        phi: i * 2.39996,
        length: (940 - 720 * t ** 0.8 + ((i * 37) % 11) * 10) * reach,
        width: 25 - 9 * t + ((i * 53) % 7) * 1.3,
        delay: 0.5 + ((i * 29) % 13) / 13, // Some answer at once, some lag
        gaze: new THREE.Quaternion(),
        fold: 0,
      };
    });
    this.started = false;
    this.motion = 0; // 0..1, how fast the spikes are moving: the sound follows it
  }

  // gaze: orientation whose +Z is the direction of the beam; alarm: 0 on patrol to 1 when locked
  update(dt, elapsed, gaze, alarm, color) {
    this.heat.copy(color).multiplyScalar(0.12 + 2.6 * alarm * alarm);
    let moved = 0;
    this.spikes.forEach((s, i) => {
      const speed = (0.7 + 7 * alarm * alarm) / s.delay;
      const k = this.started ? 1 - Math.exp(-dt * speed) : 1;
      const before = s.fold;
      moved += s.gaze.angleTo(gaze) * k;
      s.gaze.slerp(gaze, k);
      s.fold += (alarm - s.fold) * k;
      moved += Math.abs(s.fold - before) * 0.6;

      const phi = s.phi + elapsed * 0.03;
      const breathe = Math.sin(elapsed * 0.5 + i * 1.7) * 0.07 * (1 - s.fold);
      const theta = s.theta + breathe;
      const fold = s.fold * s.fold * (3 - 2 * s.fold);
      _rest.set(Math.sin(theta) * Math.cos(phi), Math.sin(theta) * Math.sin(phi), Math.cos(theta));
      // The cage: feet on a circle around the beam, tips closing in on it
      _dir.set(-0.16 * Math.cos(phi), -0.16 * Math.sin(phi), 1).normalize();
      _pos.set(Math.cos(phi) * CAGE_RADIUS, Math.sin(phi) * CAGE_RADIUS, 20 + (i % 3) * 45);
      _pos.lerpVectors(_scale.copy(_rest).multiplyScalar(_rest.z > 0 ? Math.max(CORE_REACH, OPENING_RADIUS / Math.sin(theta)) : CORE_REACH), _pos, fold).applyQuaternion(s.gaze);
      _dir.lerpVectors(_rest, _dir, fold).normalize();
      _turn.setFromUnitVectors(_z, _dir);
      _q.copy(s.gaze).multiply(_turn);
      _matrix.compose(_pos, _q, _scale.set(s.width, s.width, s.length));
      this.mesh.setMatrixAt(i, _matrix);
    });
    this.started = true;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (dt > 0) this.motion += (Math.min(1, (moved / COUNT / dt) * 3.5) - this.motion) * Math.min(1, dt * 6);
  }
}
