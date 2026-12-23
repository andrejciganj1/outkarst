import * as THREE from 'three/webgpu';

// Rock with a flatter normal than this is walked on, the rest is climbed. The player's walking code accepts slightly
// steeper ground (0.52), but from about 54 degrees up the head runs into the slope and walking stalls.
export const WALKABLE_Y = 0.6;
export const CLIMB_RANGE = 30; // Metres of vertical wall per full stamina bar
const OVERHANG_Y = -0.15; // Below this the rock leans over the player and each metre costs more...
const ROOF_Y = -0.85; // ...up to here...
const ROOF_COST = 3; // ...so short overhangs are fine and long roofs are not
const EASY_COST = 0.3; // On the gentlest rock that still needs climbing

// Stamina per metre relative to a vertical wall, from the y of the rock's normal
export function climbCost(normalY) {
  if (normalY < OVERHANG_Y) {
    return 1 + (ROOF_COST - 1) * Math.min(1, (OVERHANG_Y - normalY) / (OVERHANG_Y - ROOF_Y));
  }
  return 1 - (1 - EASY_COST) * Math.min(1, Math.max(0, normalY) / WALKABLE_Y);
}

const CLIMB_SPEED = 2.6;
const EASE_SPEED = 5; // Limit on moving to a new surface, which can be over a metre away around a sharp corner
const HANG_DRAIN = 0.025; // Stamina per second while holding still
const CHEST = 0.7; // The body point kept at a fixed distance from the rock
const REACH = 1.35; // How close a wall must be to grab it
const GRAB_COST = 0.05;
const JUMP_COST = 0.05;
const MANTLE_TIME = 0.4;
const REGRAB_DELAY = 0.35;

const HEAD_ROOM = 0.55; // The camera shows the inside of rock closer than this (near plane, corner of a wide screen)
const HEAD_FEEL = 0.75; // Where the head starts to move away
const AROUND = [];
for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) {
  if (x || y || z) AROUND.push(new THREE.Vector3(x, y, z).normalize());
}

const UP = new THREE.Vector3(0, 1, 0);

// Free climbing on terrain: hold forward against a steep wall. Moves the player along the rock surface, around
// corners and short overhangs, and pulls them up onto ledges. Towers are not climbable; they have ramps.
export class Climber {
  constructor(player) {
    this.player = player;
    this.active = false;
    this.cooldown = 0;
    this.normal = new THREE.Vector3();
    this.mantle = null; // { from, to, t } while pulling up onto a ledge
    this.head = new THREE.Vector3(); // Moves the camera away from rock, as under an overhang
    this._head = new THREE.Vector3();
    this._eye = new THREE.Vector3();
    this._ray = new THREE.Raycaster();
    this._chest = new THREE.Vector3();
    this._move = new THREE.Vector3();
    this._side = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._from = new THREE.Vector3();
    this._dir = new THREE.Vector3();
  }

  reset() {
    this.head.set(0, 0, 0);
    this.active = false;
    this.mantle = null;
    this.cooldown = 0;
  }

  release() {
    this.active = false;
    this.mantle = null;
    this.cooldown = REGRAB_DELAY;
  }

  _cast(origin, dir, far, rock) {
    this._ray.set(origin, dir);
    this._ray.near = 0;
    this._ray.far = far;
    return this._ray.intersectObjects(rock, false)[0] ?? null;
  }

  // The chest is held clear of the rock; this does the same for the head, which would go through a roof ahead of it
  updateHead(dt, rock) {
    const p = this.player;
    if (!this.active && this.head.lengthSq() < 1e-4) {
      this.head.set(0, 0, 0);
      return;
    }
    this._chest.copy(p.position).addScaledVector(UP, CHEST);
    this._eye.copy(p.position).addScaledVector(UP, p.eyeHeight);
    this._head.set(0, 0, 0);
    if (this.active) this._clear(this._head, rock, HEAD_FEEL); // Otherwise back to normal, as far as the rock allows
    this.head.lerp(this._head, Math.min(1, dt * 12));
    this._clear(this.head, rock, HEAD_ROOM);
  }

  // Changes the head offset so that nothing is between chest and head, or closer to the head than room
  _clear(head, rock, room) {
    this._keepInSight(head, rock, room);
    for (let pass = 0; pass < 3; pass++) {
      let moved = false;
      for (const dir of AROUND) {
        this._from.copy(this._eye).add(head);
        const hit = this._cast(this._from, dir, room, rock);
        if (!hit || hit.distance > room - 0.01) continue;
        head.addScaledVector(dir, hit.distance - room);
        moved = true;
      }
      if (!moved) break;
    }
    this._keepInSight(head, rock, room); // In a tight corner, moving away from one face can push through another
  }

  // Pulls the head back towards the chest until there is no rock between them
  _keepInSight(head, rock, room) {
    this._dir.copy(this._eye).add(head).sub(this._chest);
    const length = this._dir.length() || 1;
    this._dir.divideScalar(length);
    const between = this._cast(this._chest, this._dir, length + room, rock);
    if (between) head.addScaledVector(this._dir, Math.max(0, between.distance - room) - length);
  }

  _standOff(n) {
    // Further out under a roof, where the head is what points at the rock
    return 0.85 + 0.4 * Math.max(0, -n.y);
  }

  tryGrab(rock) {
    const p = this.player;
    if (this.cooldown > 0 || p.isGrappling || p.isCrouching || p.staminaExhausted || p.stamina < 0.12 * p.maxStamina) return false;
    this._dir.set(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
    // Chest first, then head: rock at head height alone also stops the player, and would push them off a ledge
    let n = null;
    for (const height of [CHEST, p.eyeHeight]) {
      this._chest.copy(p.position).addScaledVector(UP, height);
      const hit = this._cast(this._chest, this._dir, REACH, rock);
      if (!hit || hit.face.normal.y > WALKABLE_Y) continue;
      const facing = hit.face.normal.x * this._dir.x + hit.face.normal.z * this._dir.z;
      if (facing > -0.5 * Math.hypot(hit.face.normal.x, hit.face.normal.z)) continue;
      n = hit.face.normal;
      break;
    }
    if (!n) return false;
    if (!p.canClimb) {
      p.wallRefused = true;
      return false;
    }
    this.normal.copy(n);
    this.active = true;
    this._spend(GRAB_COST * Math.min(1, climbCost(n.y)));
    p.velocity.set(0, 0, 0);
    p.isGrounded = false;
    return true;
  }

  // In shares of the player's bar, however long it is: the terrain counts on CLIMB_RANGE, a shorter climb is a trap
  _spend(amount) {
    const p = this.player;
    if (p.speedBoostTimer > 0) return;
    p.stamina = Math.max(0, p.stamina - amount * p.maxStamina);
    if (p.stamina > 0) return;
    p.staminaExhausted = true;
    this.release();
  }

  // forward/right: -1..1 from the movement keys
  update(dt, rock, forward, right) {
    const p = this.player;
    p.velocity.set(0, 0, 0);
    if (this.mantle) return this._pullUp(dt);
    if (p.keys.crouch) return this.release();
    if (p.keys.jump) {
      p.velocity.copy(this.normal).multiplyScalar(5.5);
      p.velocity.y = Math.max(p.velocity.y, 0) + 5;
      this.release();
      return this._spend(JUMP_COST);
    }

    this._chest.copy(p.position).addScaledVector(UP, CHEST);
    this._up.copy(UP).addScaledVector(this.normal, -this.normal.y);
    if (this._up.lengthSq() < 0.02) this._up.set(Math.sin(p.yaw), 0, Math.cos(p.yaw));
    this._up.normalize();
    this._side.crossVectors(this._up, this.normal);
    this._move.set(0, 0, 0).addScaledVector(this._up, forward).addScaledVector(this._side, right);
    if (this._move.lengthSq() < 1e-6) return this._spend(HANG_DRAIN * dt);
    this._move.normalize();

    if (forward < 0 && this._stepDown(rock)) return;
    const step = CLIMB_SPEED * p.picks.pace * dt;
    const next = this._nextSurface(step, rock);
    if (next === 'ledge') return;
    if (!next) return this._spend(HANG_DRAIN * dt); // Nothing to hold on to that way

    // Ease towards the new surface so corners between facets do not jolt the camera
    const n = next.face.normal;
    this.normal.lerp(n, Math.min(1, dt * 14)).normalize();
    this._from.copy(next.point).addScaledVector(n, this._standOff(n));
    this._from.sub(this._chest).multiplyScalar(Math.min(1, dt * 12)).clampLength(0, EASE_SPEED * dt);
    this._from.addScaledVector(this._move, step);
    const distance = this._from.length();
    this._dir.copy(this._from).divideScalar(distance || 1);
    // Never through rock: the way out of rock is up, which could be far (see _escapeRock in player.js)
    if (this._cast(this._chest, this._dir, distance + 0.2, rock)) return this._spend(HANG_DRAIN * dt);
    this._chest.add(this._from);
    p.position.copy(this._chest).addScaledVector(UP, -CHEST);

    this._spend((step / CLIMB_RANGE) * climbCost(n.y));
  }

  // The rock to hold after moving on: around an inner corner, straight on, or around an outer corner
  _nextSurface(step, rock) {
    const standOff = this._standOff(this.normal);
    const ahead = this._cast(this._chest, this._move, standOff * 0.8, rock);
    if (ahead) {
      if (ahead.face.normal.y > WALKABLE_Y) return this._startMantle(rock, ahead) ? 'ledge' : null;
      return ahead;
    }
    this._from.copy(this._chest).addScaledVector(this._move, step);
    this._dir.copy(this.normal).negate();
    const on = this._cast(this._from, this._dir, standOff + 0.7, rock);
    if (on && on.face.normal.y <= WALKABLE_Y) return on;
    if (this._startMantle(rock, on)) return 'ledge';
    if (on) return null;
    this._from.copy(this._chest).addScaledVector(this._move, 1.7).addScaledVector(this.normal, -(standOff + 0.5));
    this._dir.copy(this._move).negate();
    const around = this._cast(this._from, this._dir, 2.4, rock);
    return around && around.face.normal.y <= WALKABLE_Y ? around : null;
  }

  // Climbing down onto ground
  _stepDown(rock) {
    this._dir.set(0, -1, 0);
    const floor = this._cast(this._chest, this._dir, CHEST + 0.15, rock);
    if (!floor || floor.face.normal.y <= WALKABLE_Y) return false;
    this.player.position.y = floor.point.y;
    this.player.isGrounded = true;
    this.release();
    return true;
  }

  // Looks for a floor with headroom just over the edge, or steps onto the walkable slope the wall eases into
  _startMantle(rock, slope = null) {
    const inward = Math.hypot(this.normal.x, this.normal.z) || 1;
    for (const reach of [1.3, 2.0]) {
      this._from.copy(this._chest);
      this._from.x -= (this.normal.x / inward) * reach;
      this._from.z -= (this.normal.z / inward) * reach;
      this._from.y += 1.9;
      this._dir.set(0, -1, 0);
      const floor = this._cast(this._from, this._dir, 3.2, rock);
      if (floor && floor.face.normal.y > WALKABLE_Y && this._mantleTo(floor.point, rock)) return true;
    }
    return slope !== null && this._mantleTo(slope.point, rock);
  }

  _mantleTo(point, rock) {
    this._from.copy(point).addScaledVector(UP, 0.1);
    if (this._cast(this._from, UP, 1.5, rock)) return false;
    // Nothing in the way of the body going up and over
    const rise = point.y + 1 - this._chest.y;
    if (rise > 0 && this._cast(this._chest, UP, rise + 0.4, rock)) return false;
    this.mantle = { from: this.player.position.clone(), to: point.clone(), t: 0 };
    return true;
  }

  _pullUp(dt) {
    const p = this.player;
    const m = this.mantle;
    m.t = Math.min(1, m.t + dt / MANTLE_TIME);
    // Up first, then in over the edge
    const up = Math.min(1, m.t * 1.6);
    const over = Math.max(0, (m.t - 0.35) / 0.65);
    p.position.set(
      m.from.x + (m.to.x - m.from.x) * over,
      m.from.y + (m.to.y - m.from.y) * up,
      m.from.z + (m.to.z - m.from.z) * over
    );
    if (m.t < 1) return;
    p.isGrounded = true;
    this.active = false;
    this.mantle = null;
    this.cooldown = 0;
  }
}
