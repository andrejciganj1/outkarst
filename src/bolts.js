import * as THREE from 'three/webgpu';
import { attribute, pow, vec3 } from 'three/tsl';
import { rockAlong } from './collision.js';
import { createGlowTexture } from './glow.js';
import { addHaze } from './haze.js';

// Things in the air that kill: straight bolts from the Hydras and homing shards from the Broken spires.
export const BOLT_COLOR = 0xb8ff3c;
const MAX_BOLTS = 48;
const LOOK_AHEAD = 8; // Metres a homing shard checks for rock at a time: it turns, so further ahead means little
const HIT_RADIUS = 1.15;
const PASS_RADIUS = 11; // A miss closer than this is heard
const FLASH_TIME = 0.28;
const BLAST_TIME = 0.5;
const SPARKS = 9;
const LOSE_SIGHT_TIME = 0.5; // A shard that cannot see its target this long flies on straight
const SIGHT_INTERVAL = 0.12;
const COMMIT_RANGE = 75; // Metres from the player at which a shard starts to lose its grip, so that a late dodge works
const COMMIT_TURN = 0.1; // How much of its turning is left right in front of the player
const TRAIL_STEP = 0.12; // Seconds between the points of a trail
const TRAIL_POINTS = 36; // Over four seconds: the whole bend
const MAX_TRAIL = 12 * (TRAIL_POINTS + SPARKS);
const _forward = new THREE.Vector3(0, 0, 1);
const _want = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _to = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _matrix = new THREE.Matrix4();

function tailMaterial() {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
  material.colorNode = vec3(0.48, 1, 0.045);
  material.opacityNode = pow(attribute('along', 'float'), 2).mul(0.75);
  return material;
}

function trailMaterial(opacity = 0.5) {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
  material.colorNode = vec3(0.48, 1, 0.045);
  material.opacity = opacity;
  return material;
}

// A cone from its point at z = -1 to its foot at z = 0
function tailGeometry() {
  const geometry = new THREE.ConeGeometry(1, 1, 8, 3, true);
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, 0, -0.5);
  const { position } = geometry.attributes;
  geometry.setAttribute('along', new THREE.BufferAttribute(Float32Array.from({ length: position.count }, (_, i) => position.getZ(i) + 1), 1));
  return geometry;
}

export function shardGeometry() {
  const geometry = new THREE.OctahedronGeometry(1);
  geometry.scale(0.75, 0.75, 1);
  const { position } = geometry.attributes;
  for (let i = 0; i < position.count; i++) position.setZ(i, position.getZ(i) * (position.getZ(i) > 0 ? 4.6 : 2)); // Long point in front
  geometry.computeVertexNormals();
  return geometry;
}

// Distance from p to the line from a to b
export function segmentDistance(p, a, b) {
  _to.subVectors(b, a);
  const t = Math.max(0, Math.min(1, _want.subVectors(p, a).dot(_to) / (_to.lengthSq() || 1)));
  return _want.copy(a).addScaledVector(_to, t).distanceTo(p);
}

export class Bolts {
  constructor(scene, world, shardMaterial) {
    this.world = world;
    this.list = [];
    this._ray = new THREE.Raycaster();

    const instanced = (geometry, material, max = MAX_BOLTS) => {
      const mesh = new THREE.InstancedMesh(geometry, material, max);
      mesh.frustumCulled = false;
      mesh.instanceMatrix.array.fill(0); // Unused ones have no size
      mesh.visible = false;
      scene.add(mesh);
      return mesh;
    };
    const body = new THREE.CapsuleGeometry(0.22, 3.4, 3, 8);
    body.rotateX(Math.PI / 2);
    this.bodies = instanced(body, addHaze(new THREE.MeshBasicNodeMaterial({ color: 0xf0ffd0, fog: false })));
    this.shards = instanced(shardGeometry(), shardMaterial);
    this.tails = instanced(tailGeometry(), tailMaterial());
    const piece = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true);
    piece.rotateX(Math.PI / 2);
    this.trails = instanced(piece, trailMaterial(), MAX_TRAIL); // The path of each shard, so that one sees it turn
    this.blasts = instanced(new THREE.IcosahedronGeometry(1, 3), trailMaterial(0.25));
    const map = createGlowTexture();
    this.glows = Array.from({ length: MAX_BOLTS }, () => {
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({
        map, color: BOLT_COLOR, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      }));
      glow.visible = false;
      scene.add(glow);
      return glow;
    });
  }

  // owner: the tower it comes from, whose own walls do not stop it. turnRate: radians per second, for homing shards;
  // bendRate: the same until it has come round to the player, which sets how far it swings out; coast: seconds before it starts to turn;
  // blast: metres around the place where it lands that kill
  launch({ from, dir, speed, life, owner, turnRate = 0, bendRate = turnRate, coast = 0, blast = 0 }) {
    if (this.list.length >= MAX_BOLTS) return null;
    const bolt = {
      pos: from.clone(), prev: from.clone(), dir: dir.clone().normalize(), speed, life, owner, turnRate, bendRate, coast, blast, trail: [], trailTimer: 0, aimed: false,
      homing: turnRate > 0, unseen: 0, nextLook: 0, clear: 0, closest: Infinity, flash: 0,
    };
    // A straight one flies towards something that does not move, so that only needs finding once
    if (!bolt.homing) bolt.clear = this._freeAlong(bolt, speed * life);
    this.list.push(bolt);
    return bolt;
  }

  clear() {
    this.list.length = 0;
    this._draw(null);
  }

  // Metres until rock or a building, at most max. Infinity if there is none
  _freeAlong(bolt, max) {
    let free = rockAlong(this.world.collision, bolt.pos, bolt.dir, 0, max);
    if (free < 0) free = Infinity;
    const end = _to.copy(bolt.pos).addScaledVector(bolt.dir, max);
    const solids = this.world.getExtraSolidsBetween(bolt.pos, end).filter((mesh) => !bolt.owner?.solidMeshes.includes(mesh));
    if (solids.length > 0) {
      this._ray.set(bolt.pos, bolt.dir);
      this._ray.far = Math.min(max, free);
      free = Math.min(free, this._ray.intersectObjects(solids, false)[0]?.distance ?? Infinity);
    }
    return free;
  }

  // Does the explosion of a bolt that has just landed reach the player? Only what stands in between protects them
  _blastReaches(bolt, head, feet) {
    if (segmentDistance(bolt.pos, feet, head) > bolt.blast) return false;
    const from = bolt.pos.clone().addScaledVector(bolt.dir, -0.3); // Off the surface it landed on
    return [0.3, 1].some((part) => {
      const dir = feet.clone().lerp(head, part).sub(from);
      const distance = dir.length();
      return distance < 0.1 || this._freeAlong({ pos: from, dir: dir.divideScalar(distance) }, distance) >= distance;
    });
  }

  _steer(bolt, dt, target, canSee) {
    bolt.nextLook -= dt;
    if (bolt.nextLook <= 0) {
      bolt.nextLook = SIGHT_INTERVAL;
      bolt.sees = canSee(bolt.pos, target);
    }
    bolt.unseen = bolt.sees ? 0 : bolt.unseen + dt;
    _want.subVectors(target, bolt.pos);
    const distance = _want.length();
    _want.divideScalar(distance || 1);
    const facing = _want.dot(bolt.dir);
    if (facing > 0.9) bolt.aimed = true; // Has come round to the player since the launch
    // Out of sight, or it has flown past: it does not come round again
    if (bolt.unseen > LOSE_SIGHT_TIME || (bolt.aimed && distance < 60 && facing < 0.2) || bolt.owner?.disabled) {
      bolt.homing = false;
      return;
    }
    if (bolt.coast > 0) {
      bolt.coast -= dt;
      return;
    }
    const angle = bolt.dir.angleTo(_want);
    if (angle < 1e-4) return;
    const rate = bolt.aimed ? bolt.turnRate * (COMMIT_TURN + (1 - COMMIT_TURN) * Math.min(1, distance / COMMIT_RANGE)) : bolt.bendRate;
    _axis.crossVectors(bolt.dir, _want).normalize();
    bolt.dir.applyAxisAngle(_axis, Math.min(angle, rate * dt)).normalize();
  }

  // target: the player's head; feet: where they stand. Returns the distance to the nearest shard that is after the player, or Infinity
  update(dt, target, { feet = target, canSee, onHit, onPass, onImpact } = {}) {
    let nearest = Infinity;
    let hit = false;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const bolt = this.list[i];
      if (bolt.flash > 0) {
        bolt.flash -= dt;
        if (bolt.flash <= 0) this.list.splice(i, 1);
        continue;
      }
      if (bolt.homing) this._steer(bolt, dt, target, canSee);
      let step = bolt.speed * dt;
      if (bolt.turnRate > 0 && bolt.clear < step) {
        const free = this._freeAlong(bolt, LOOK_AHEAD);
        bolt.clear = free;
        bolt.stops = free < Infinity;
        if (!bolt.stops) bolt.clear = LOOK_AHEAD;
      } else if (bolt.turnRate === 0) bolt.stops = bolt.clear < Infinity;
      const ends = bolt.stops && bolt.clear <= step;
      if (ends) step = Math.max(0, bolt.clear);
      bolt.clear -= step;
      bolt.prev.copy(bolt.pos);
      bolt.pos.addScaledVector(bolt.dir, step);
      bolt.life -= dt;
      if (bolt.turnRate > 0 && (bolt.trailTimer -= dt) <= 0) {
        bolt.trailTimer = TRAIL_STEP;
        bolt.trail.unshift(bolt.pos.clone());
        bolt.trail.length = Math.min(bolt.trail.length, TRAIL_POINTS);
      }

      const distance = segmentDistance(target, bolt.prev, bolt.pos);
      if (distance < HIT_RADIUS) {
        hit = true;
        bolt.exploded = bolt.blast > 0;
        bolt.flash = bolt.exploded ? BLAST_TIME : FLASH_TIME;
        if (bolt.exploded) onImpact?.(distance, true);
        continue;
      }
      // Heard as it goes by, once
      if (distance > bolt.closest && bolt.closest < PASS_RADIUS && !bolt.heard) {
        bolt.heard = true;
        onPass?.(bolt.closest);
      }
      bolt.closest = Math.min(bolt.closest, distance);
      if (bolt.homing) nearest = Math.min(nearest, distance);
      if (ends || bolt.life <= 0) {
        bolt.exploded = ends && bolt.blast > 0;
        bolt.flash = bolt.exploded ? BLAST_TIME : FLASH_TIME;
        if (bolt.exploded && this._blastReaches(bolt, target, feet)) hit = true;
        if (ends) onImpact?.(bolt.pos.distanceTo(target), bolt.exploded);
      }
    }
    this._draw(target);
    if (hit) onHit?.();
    return nearest;
  }

  _draw(eye) {
    let blasts = 0, bodies = 0, shards = 0, tails = 0, trails = 0;
    this.glows.forEach((glow, i) => {
      const bolt = this.list[i];
      glow.visible = Boolean(bolt);
      if (!bolt) return;
      const away = bolt.pos.distanceTo(eye);
      glow.position.copy(bolt.pos);
      if (bolt.exploded) {
        // A ball as wide as what it kills, and sparks thrown back from the surface
        const age = 1 - bolt.flash / BLAST_TIME, grown = 1 - (1 - age) ** 3;
        this.blasts.setMatrixAt(blasts++, _matrix.compose(bolt.pos, _q.identity(), _scale.setScalar(bolt.blast * Math.min(1, grown * 1.6) * Math.min(1, (1 - age) * 2))));
        glow.scale.setScalar(bolt.blast * (3 + 3 * grown));
        glow.material.opacity = (1 - age) * Math.min(1, Math.max(0, (away - 2) / 10));
        for (let n = 0; n < SPARKS && trails < MAX_TRAIL; n++) {
          const turn = n * 2.4, z = 1 - (2 * n + 1) / SPARKS;
          _axis.set(Math.cos(turn) * Math.sqrt(1 - z * z), z, Math.sin(turn) * Math.sqrt(1 - z * z));
          if (_axis.dot(bolt.dir) > 0) _axis.addScaledVector(bolt.dir, -2 * _axis.dot(bolt.dir));
          const width = Math.max(0.07, away * 0.002) * (1 - age);
          _q2.setFromUnitVectors(_forward, _axis);
          this.trails.setMatrixAt(trails++, _matrix.compose(_pos.copy(bolt.pos).addScaledVector(_axis, 0.4 + bolt.blast * 1.5 * grown), _q2, _scale.set(width, width, 1.4 * (1 - age) + 0.1)));
        }
        return;
      }
      if (bolt.flash > 0) {
        const left = bolt.flash / FLASH_TIME;
        glow.scale.setScalar(4 + 9 * (1 - left));
        glow.material.opacity = left * Math.min(1, Math.max(0, (away - 2) / 14)); // A miss must not blind the player
        return;
      }
      _q.setFromUnitVectors(_forward, bolt.dir);
      // Still a visible point from far away, and no white-out when one passes right in front of the eyes
      glow.scale.setScalar(Math.max(bolt.turnRate ? 3 : 3.4, away * (bolt.turnRate ? 0.03 : 0.014)));
      glow.material.opacity = Math.min(1, Math.max(0, (away - 1.5) / 6)) * 0.9;
      if (bolt.turnRate) {
        this.shards.setMatrixAt(shards++, _matrix.compose(bolt.pos, _q, _scale.set(1, 1, 1)));
        glow.position.addScaledVector(_pos.subVectors(eye, bolt.pos).normalize(), Math.min(4, away / 2)); // In front of the shard, which would hide it on its way here
      } else this.bodies.setMatrixAt(bodies++, _matrix.compose(bolt.pos, _q, _scale.set(1, 1, 1)));
      const length = bolt.turnRate ? 5 : 9;
      let front = bolt.pos;
      bolt.trail.forEach((point, n) => {
        const span = _axis.subVectors(front, point).length();
        if (trails < MAX_TRAIL && span > 0.01) {
          const width = Math.max(0.35, away * 0.0032) * (1 - n / TRAIL_POINTS);
          _q2.setFromUnitVectors(_forward, _axis.divideScalar(span));
          this.trails.setMatrixAt(trails++, _matrix.compose(_pos.addVectors(front, point).multiplyScalar(0.5), _q2, _scale.set(width, width, span)));
        }
        front = point;
      });
      this.tails.setMatrixAt(tails++, _matrix.compose(_pos.copy(bolt.pos).addScaledVector(bolt.dir, -1.4), _q, _scale.set(0.5, 0.5, length)));
    });
    for (const [mesh, count] of [[this.blasts, blasts], [this.bodies, bodies], [this.shards, shards], [this.tails, tails], [this.trails, trails]]) {
      // Not mesh.count: three r170 builds the shader for the count it first sees, and later ones would stay invisible
      mesh.instanceMatrix.array.fill(0, count * 16);
      mesh.visible = count > 0;
      if (count > 0) mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
