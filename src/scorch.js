import * as THREE from 'three/webgpu';
import { attribute, cameraProjectionMatrix, cameraViewMatrix, exp, max, positionLocal, sin, smoothstep, uniform, varying, vec3, vec4 } from 'three/tsl';
import { Particles } from './burn.js';

// The line that the beam of a Fork burns into the ground: it glows lime, then stays dark for a while and fades. Only for
// show: walking over it is safe. All Forks share one ribbon of short pieces, the oldest reused first. It is laid over the
// ground as its own mesh. Not in the terrain material: a loop there made every frame 2 to 3 times slower on an M1 Pro, even
// with no line to be seen.
export const SCORCH_LIFE = 10; // Seconds
const PIECES = 128;
const PIECE_LENGTH = 1.2;
const HALF_WIDTH = 1.7;
const BREAK = 3; // Metres in one frame: the beam slipped over an edge, so the line starts anew
const PROBE = 0.25; // Metres beside the beam at which the slope of the ground is felt
const SMOKE_RATE = 15; // Puffs per second, one in three from the ground it left a moment ago
const _across = new THREE.Vector3();
const _up = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _dir = new THREE.Vector3();
const uTime = uniform(0);

function createMaterial() {
  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, // Darkens and glows in one go
  });
  // Drawn a little nearer to the camera than it lies, or uneven ground would come through
  const view = cameraViewMatrix.mul(vec4(positionLocal, 1)).xyz;
  const distance = view.length();
  material.vertexNode = cameraProjectionMatrix.mul(vec4(view.mul(distance.mul(0.004).add(0.35).div(max(distance, 1)).min(0.3).oneMinus()), 1));
  const p = varying(positionLocal);
  const place = varying(attribute('place', 'vec2')); // x: metres from the middle, y: when the beam was here
  const age = max(uTime.sub(place.y), 0);
  const left = smoothstep(SCORCH_LIFE * 0.5, SCORCH_LIFE, age).oneMinus();
  const ragged = sin(p.x.mul(5.1).add(sin(p.z.mul(3.7)).mul(2))).mul(0.11).add(sin(p.z.mul(8.3).add(p.y.mul(4))).mul(0.09));
  const away = place.x.abs().add(ragged);
  const glow = smoothstep(0.1, 0.95, away).oneMinus().mul(exp(age.div(-0.7)).add(exp(age.div(-3.5)).mul(0.4))).mul(left);
  const char = smoothstep(0.5, 1.45, away).oneMinus().mul(left);
  material.colorNode = vec3(0.75, 2.3, 0.16).mul(glow);
  material.opacityNode = char.mul(0.75);
  return material;
}

export class Scorch {
  constructor(scene) {
    this.smoke = new Particles(scene, 72, THREE.NormalBlending, [1.5, 9]);
    this.owed = 0;
    this.current = 0;
    this.source = null; // Which tower drew last
    this.last = new THREE.Vector3();
    this.normal = new THREE.Vector3(0, 1, 0);
    // a and b: the ends of a piece; side: half its width there; since and until: when the beam was there
    this.list = Array.from({ length: PIECES }, () => ({
      a: new THREE.Vector3(), b: new THREE.Vector3(), sideA: new THREE.Vector3(), sideB: new THREE.Vector3(), since: -1e3, until: -1e3,
    }));
    const geometry = new THREE.BufferGeometry();
    this.position = new THREE.BufferAttribute(new Float32Array(PIECES * 12), 3).setUsage(THREE.DynamicDrawUsage);
    this.place = new THREE.BufferAttribute(new Float32Array(PIECES * 8), 2).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', this.position);
    geometry.setAttribute('place', this.place);
    geometry.setIndex(this.list.flatMap((_, i) => [0, 1, 2, 2, 1, 3].map((k) => i * 4 + k)));
    this.mesh = new THREE.Mesh(geometry, createMaterial());
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -0.5; // Under the smoke and the beam
    scene.add(this.mesh);
    this.clear();
  }

  clear() {
    for (const piece of this.list) piece.since = piece.until = -1e3;
    this.position.array.fill(0);
    this.position.needsUpdate = true;
    this.mesh.visible = false;
    this.lift();
    for (const puff of this.smoke.items) puff.life = 0;
    this.smoke.update(0);
  }

  // The beam leaves the ground
  lift() {
    if (this.source) { // The line ends in a point
      const piece = this.list[this.current];
      piece.sideB.set(0, 0, 0);
      this._write(this.current, piece);
    }
    this.source = null;
  }

  // The beam of `source` comes from `from` and is on the ground at `spot`. free(from, dir, max): metres until rock
  draw(source, spot, time, from, free) {
    const broken = this.source !== source || this.last.distanceTo(spot) > BREAK;
    if (broken) this.lift();
    let piece = this.list[this.current];
    if (broken || piece.a.distanceTo(spot) > PIECE_LENGTH) {
      this._feel(spot, from, free);
      const before = piece;
      if (!broken) this._end(before, spot, time);
      this.current = (this.current + 1) % PIECES;
      piece = this.list[this.current];
      piece.a.copy(spot);
      piece.sideA.copy(broken ? _across.set(0, 0, 0) : before.sideB); // A new line starts in a point
      piece.since = time;
    }
    this._end(piece, spot, time);
    this.source = source;
    this.last.copy(spot);
  }

  _end(piece, spot, time) {
    piece.b.copy(spot);
    piece.until = time;
    _across.subVectors(spot, piece.a);
    if (_across.lengthSq() > 0.01) piece.sideB.crossVectors(this.normal, _across).setLength(HALF_WIDTH);
    else piece.sideB.copy(piece.sideA);
    this._write(this.list.indexOf(piece), piece);
  }

  // How the ground leans at the spot, from two more points beside the beam
  _feel(spot, from, free) {
    const reach = from.distanceTo(spot);
    _dir.subVectors(spot, from).normalize();
    _across.set(-_dir.z, 0, _dir.x).normalize();
    _up.crossVectors(_across, _dir);
    const touch = (out, aside) => {
      out.copy(spot).addScaledVector(aside, PROBE).sub(from).normalize();
      const distance = free(from, out, reach + 12);
      out.multiplyScalar(distance).add(from);
      return distance < Infinity && out.distanceTo(spot) < 6;
    };
    if (!touch(_a, _across) || !touch(_b, _up)) return; // At an edge: as before
    _a.sub(spot).cross(_b.sub(spot));
    if (_a.lengthSq() < 1e-8) return;
    this.normal.copy(_a).normalize();
    if (this.normal.dot(_dir) > 0) this.normal.negate();
  }

  _write(i, { a, b, sideA, sideB, since, until }) {
    const { normal } = this;
    [[a, sideA, since], [b, sideB, until]].forEach(([at, side, when], end) => {
      for (const s of [-1, 1]) {
        const k = i * 4 + end * 2 + (s + 1) / 2;
        this.position.setXYZ(k, at.x + side.x * s + normal.x * 0.08, at.y + side.y * s + normal.y * 0.08, at.z + side.z * s + normal.z * 0.08);
        this.place.setXY(k, HALF_WIDTH * s, when);
      }
    });
    this.position.needsUpdate = this.place.needsUpdate = true;
  }

  update(dt, time) {
    uTime.value = time;
    this.owed = this.source ? Math.min(3, this.owed + dt * SMOKE_RATE) : 0;
    for (; this.owed >= 1; this.owed--) this._puff();
    this.smoke.update(dt);
    this.mesh.visible = this.list.some(({ until }) => time - until < SCORCH_LIFE);
  }

  _puff() {
    let from = this.last;
    if (Math.random() < 0.33) {
      const old = this.list[(this.current - 1 - Math.floor(Math.random() * 14) + PIECES) % PIECES];
      if (old.b.distanceTo(from) < 30) from = old.b;
    }
    const shade = 0.3 + Math.random() * 0.18; // Pale, as if lit by the beam: dark smoke drowns in its glow
    this.smoke.spawn({
      x: from.x + (Math.random() - 0.5) * 0.8, y: from.y + 0.3, z: from.z + (Math.random() - 0.5) * 0.8,
      life: 2.2 + Math.random() * 1.8, vx: 0.5 + Math.random() * 0.7, vy: 1.3 + Math.random() * 1.3, vz: (Math.random() - 0.5) * 0.8,
      size: 1.2 + Math.random() * 0.8, grow: 1.3, r: shade * 0.92, g: shade, b: shade * 0.86, alpha: 0.36,
    });
  }

  // For tests: the pieces still to be seen, oldest first
  pieces(time) {
    return this.list.filter(({ until }) => time - until < SCORCH_LIFE).sort((p, q) => p.until - q.until || p.since - q.since);
  }
}
