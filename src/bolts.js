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
const LOSE_SIGHT_TIME = 0.5; // A shard that cannot see its target this long flies on straight
const SIGHT_INTERVAL = 0.12;
const _forward = new THREE.Vector3(0, 0, 1);
const _want = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _to = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _matrix = new THREE.Matrix4();

function tailMaterial() {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
  material.colorNode = vec3(0.48, 1, 0.045);
  material.opacityNode = pow(attribute('along', 'float'), 2).mul(0.75);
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

    const instanced = (geometry, material) => {
      const mesh = new THREE.InstancedMesh(geometry, material, MAX_BOLTS);
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.visible = false;
      scene.add(mesh);
      return mesh;
    };
    const body = new THREE.CapsuleGeometry(0.22, 3.4, 3, 8);
    body.rotateX(Math.PI / 2);
    this.bodies = instanced(body, addHaze(new THREE.MeshBasicNodeMaterial({ color: 0xf0ffd0, fog: false })));
    this.shards = instanced(shardGeometry(), shardMaterial);
    this.tails = instanced(tailGeometry(), tailMaterial());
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

  // owner: the tower it comes from, whose own walls do not stop it. turnRate: radians per second, for homing shards
  launch({ from, dir, speed, life, owner, turnRate = 0 }) {
    if (this.list.length >= MAX_BOLTS) return null;
    const bolt = {
      pos: from.clone(), prev: from.clone(), dir: dir.clone().normalize(), speed, life, owner, turnRate,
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
    // Out of sight, or it has flown past: it does not come round again
    if (bolt.unseen > LOSE_SIGHT_TIME || (distance < 60 && _want.dot(bolt.dir) < 0.2) || bolt.owner?.disabled) {
      bolt.homing = false;
      return;
    }
    const angle = bolt.dir.angleTo(_want);
    if (angle < 1e-4) return;
    _axis.crossVectors(bolt.dir, _want).normalize();
    bolt.dir.applyAxisAngle(_axis, Math.min(angle, bolt.turnRate * dt)).normalize();
  }

  // target: the player's head. Returns the distance to the nearest shard that is after the player, or Infinity
  update(dt, target, { canSee, onHit, onPass, onImpact } = {}) {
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

      const distance = segmentDistance(target, bolt.prev, bolt.pos);
      if (distance < HIT_RADIUS) {
        hit = true;
        bolt.flash = FLASH_TIME;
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
        bolt.flash = FLASH_TIME;
        if (ends) onImpact?.(bolt.pos.distanceTo(target));
      }
    }
    this._draw(target);
    if (hit) onHit?.();
    return nearest;
  }

  _draw(eye) {
    let bodies = 0, shards = 0, tails = 0;
    this.glows.forEach((glow, i) => {
      const bolt = this.list[i];
      glow.visible = Boolean(bolt);
      if (!bolt) return;
      const away = bolt.pos.distanceTo(eye);
      glow.position.copy(bolt.pos);
      if (bolt.flash > 0) {
        const left = bolt.flash / FLASH_TIME;
        glow.scale.setScalar(4 + 9 * (1 - left));
        glow.material.opacity = left * Math.min(1, Math.max(0, (away - 2) / 14)); // A miss must not blind the player
        return;
      }
      _q.setFromUnitVectors(_forward, bolt.dir);
      // Still a visible point from far away, and no white-out when one passes right in front of the eyes
      glow.scale.setScalar(Math.max(bolt.turnRate ? 2.6 : 3.4, away * 0.014));
      glow.material.opacity = Math.min(1, Math.max(0, (away - 1.5) / 6)) * 0.9;
      if (bolt.turnRate) {
        this.shards.setMatrixAt(shards++, _matrix.compose(bolt.pos, _q, _scale.set(1, 1, 1)));
        glow.position.addScaledVector(bolt.dir, -2);
      } else this.bodies.setMatrixAt(bodies++, _matrix.compose(bolt.pos, _q, _scale.set(1, 1, 1)));
      const length = bolt.turnRate ? 15 : 9;
      this.tails.setMatrixAt(tails++, _matrix.compose(_pos.copy(bolt.pos).addScaledVector(bolt.dir, -1.4), _q, _scale.set(0.5, 0.5, length)));
    });
    for (const [mesh, count] of [[this.bodies, bodies], [this.shards, shards], [this.tails, tails]]) {
      mesh.count = count;
      mesh.visible = count > 0;
      if (count > 0) mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
