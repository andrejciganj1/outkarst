import * as THREE from 'three/webgpu';
import { Fn, If, Loop, max, uniform, uniformArray, vec2, vec3, wgslFn } from 'three/tsl';
import { Particles } from './burn.js';

// The line that the beam of a Fork burns into the ground: it glows lime, then stays dark for a while and fades. The terrain
// material draws it. Only for show: walking over it is safe. All Forks share one line of pieces, the oldest reused first.
export const SCORCH_LIFE = 10; // Seconds
const PIECES = 32;
const PIECE_LENGTH = 2.5;
const BREAK = 3; // Metres in one frame: the beam slipped over an edge, so the line starts anew
const MARGIN = 2;
const SMOKE_RATE = 15; // Puffs per second, one in three from the ground it left a moment ago

const starts = Array.from({ length: PIECES }, () => new THREE.Vector4(0, -1e5, 0, -1e3)); // w: when the beam was there
const ends = Array.from({ length: PIECES }, () => new THREE.Vector4(0, -1e5, 0, -1e3));
const uStarts = uniformArray(starts, 'vec4');
const uEnds = uniformArray(ends, 'vec4');
const uTime = uniform(0);
const bounds = new THREE.Vector4(0, 0, 0, -1); // Sphere around the whole line, so that all other ground skips it
const uBounds = uniform(bounds);

const piece = wgslFn(/* wgsl */ `
  fn scorchPiece(p: vec3<f32>, a: vec4<f32>, b: vec4<f32>, time: f32) -> vec2<f32> {
    let ab = b.xyz - a.xyz;
    let t = clamp(dot(p - a.xyz, ab) / max(dot(ab, ab), 0.01), 0.0, 1.0);
    let age = max(time - mix(a.w, b.w, t), 0.0);
    let left = 1.0 - smoothstep(${(SCORCH_LIFE * 0.5).toFixed(1)}, ${SCORCH_LIFE.toFixed(1)}, age);
    let ragged = 0.11 * sin(p.x * 5.1 + 2.0 * sin(p.z * 3.7)) + 0.09 * sin(p.z * 8.3 + p.y * 4.0);
    let away = length(p - a.xyz - ab * t) + ragged;
    let glow = (1.0 - smoothstep(0.1, 0.95, away)) * (exp(-age / 0.7) + 0.4 * exp(-age / 3.5));
    return vec2<f32>(glow, 1.0 - smoothstep(0.5, 1.6, away)) * left;
  }
`);

// The colour of the ground with the line on it
export const scorched = Fn(([color, position]) => {
  const burn = vec2(0).toVar();
  If(position.distance(uBounds.xyz).lessThan(uBounds.w), () => {
    Loop(PIECES, ({ i }) => {
      burn.assign(max(burn, piece(position, uStarts.element(i), uEnds.element(i), uTime)));
    });
  });
  return color.mul(burn.y.mul(0.75).oneMinus()).add(vec3(0.75, 2.3, 0.16).mul(burn.x));
});

export class Scorch {
  constructor(scene) {
    this.smoke = new Particles(scene, 72, THREE.NormalBlending, [1.5, 9]);
    this.owed = 0;
    this.current = 0;
    this.source = null; // Which tower drew last
    this.last = new THREE.Vector3();
    this.clear();
  }

  clear() {
    for (const v of [...starts, ...ends]) v.set(0, -1e5, 0, -1e3);
    this.lift();
    bounds.w = -1;
    for (const puff of this.smoke.items) puff.life = 0;
    this.smoke.update(0);
  }

  // The beam leaves the ground
  lift() {
    this.source = null;
  }

  // The beam of `source` is on the ground at `spot`
  draw(source, spot, time) {
    const broken = this.source !== source || this.last.distanceTo(spot) > BREAK;
    const a = starts[this.current];
    if (broken || Math.hypot(spot.x - a.x, spot.y - a.y, spot.z - a.z) > PIECE_LENGTH) {
      if (!broken) ends[this.current].set(spot.x, spot.y, spot.z, time);
      this.current = (this.current + 1) % PIECES;
      starts[this.current].set(spot.x, spot.y, spot.z, time);
    }
    ends[this.current].set(spot.x, spot.y, spot.z, time);
    this.source = source;
    this.last.copy(spot);
  }

  update(dt, time) {
    uTime.value = time;
    this.owed = this.source ? Math.min(3, this.owed + dt * SMOKE_RATE) : 0;
    for (; this.owed >= 1; this.owed--) this._puff();
    this.smoke.update(dt);
    const live = [];
    for (let i = 0; i < PIECES; i++) if (time - ends[i].w < SCORCH_LIFE) live.push(starts[i], ends[i]);
    if (live.length === 0) {
      bounds.w = -1;
      return;
    }
    bounds.set(0, 0, 0, 0);
    for (const v of live) { bounds.x += v.x / live.length; bounds.y += v.y / live.length; bounds.z += v.z / live.length; }
    for (const v of live) bounds.w = Math.max(bounds.w, Math.hypot(v.x - bounds.x, v.y - bounds.y, v.z - bounds.z));
    bounds.w += MARGIN;
  }

  _puff() {
    let from = this.last;
    if (Math.random() < 0.33) {
      const old = ends[(this.current - 1 - Math.floor(Math.random() * 6) + PIECES) % PIECES];
      if (Math.hypot(old.x - from.x, old.y - from.y, old.z - from.z) < 30) from = old;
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
    return starts.map((a, i) => ({ a, b: ends[i] })).filter(({ b }) => time - b.w < SCORCH_LIFE).sort((p, q) => p.b.w - q.b.w);
  }

  get reach() {
    return bounds.w;
  }
}
