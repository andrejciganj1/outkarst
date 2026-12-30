import * as THREE from 'three/webgpu';

const STRIDE = 1.9; // Metres climbed between placements, left and right in turn
const SWING_TIME = 0.5;
const WIND_UP = 0.65; // Share of the swing spent raising the pick
const PULL = 1.6; // Climbing pace after a hit, hauling up on the pick...
const WAIT = 0.25; // ...and while the next one swings
const STOW_TIME = 0.2;
const SPREAD = 0.27; // Sideways from the middle of the view
const AIM_AHEAD = 0.45; // Ahead of the middle of the view, so a pick crosses it as the player climbs
const REACH = 1.25; // From the eye, along the rock
const BITE = 0.05; // How deep the tip sits in the rock

const SIZE = 1.25;
const GRIP = new THREE.Vector3(0, -0.36, 0.263).multiplyScalar(SIZE); // What a swing turns around
const CHIPS_PER_HIT = 14;
const ROCK = new THREE.Color(0x5d6b7d);
const SPARK = new THREE.Color(0xffc37a);

const _rock = new THREE.Color();
const UP = new THREE.Vector3(0, 1, 0);

// The tip is at the origin and points along -z, into the rock; the shaft hangs down along -y
function buildPick(parts) {
  const pick = new THREE.Group();
  for (const [geometry, material, x, y, z, tilt] of parts) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.rotation.x = tilt;
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    pick.add(mesh);
  }
  pick.scale.setScalar(SIZE);
  pick.visible = false;
  return pick;
}

// A pair of climbing picks. Each is planted at a real point on the rock and stays there while the player climbs past.
export class ClimbingPicks {
  constructor(scene, light) {
    this.light = light;
    // A little light of their own (emissive), or they vanish against unlit walls
    const steel = light.material({ color: 0xa9b6c4, metalness: 0.35, roughness: 0.4, emissive: 0x2a3a4a });
    const grip = light.material({ color: 0x3a3036, roughness: 0.9, emissive: 0x120e12, flatShading: false });
    const band = new THREE.MeshBasicMaterial({ color: 0x7ce8ff });
    const parts = [
      [new THREE.ConeGeometry(0.022, 0.2, 4), steel, 0, 0, 0.1, -Math.PI / 2],
      [new THREE.BoxGeometry(0.036, 0.05, 0.09), steel, 0, 0, 0.235, 0],
      [new THREE.BoxGeometry(0.07, 0.014, 0.08), steel, 0, 0, 0.31, 0.25],
      [new THREE.CylinderGeometry(0.013, 0.015, 0.26, 6), steel, 0, -0.14, 0.245, -0.08],
      [new THREE.CylinderGeometry(0.02, 0.022, 0.2, 6), grip, 0, -0.36, 0.263, -0.08],
      [new THREE.CylinderGeometry(0.021, 0.021, 0.014, 6), band, 0, -0.255, 0.254, -0.08],
    ];
    this.hands = [-1, 1].map((side) => {
      const mesh = buildPick(parts);
      scene.add(mesh);
      return {
        side, mesh, t: 1,
        from: new THREE.Vector3(), to: new THREE.Vector3(), normal: new THREE.Vector3(),
        fromQuat: new THREE.Quaternion(), toQuat: new THREE.Quaternion(),
      };
    });
    this.chips = Array.from({ length: CHIPS_PER_HIT * 3 }, () => ({
      age: 1, life: 0, size: 0, position: new THREE.Vector3(), velocity: new THREE.Vector3(),
    }));
    this.chipMesh = new THREE.InstancedMesh(new THREE.TetrahedronGeometry(1), new THREE.MeshBasicMaterial(), this.chips.length);
    this.chips.forEach((_, i) => this.chipMesh.setColorAt(i, ROCK));
    this.chipMesh.frustumCulled = false;
    this.chipMesh.visible = false;
    scene.add(this.chipMesh);
    this._nextChip = 0;
    this._spin = new THREE.Euler();
    this.pace = 1; // Climbing speed in time with the hits
    this.next = 1;
    this.stow = 1; // 0 in use, 1 put away
    this._last = new THREE.Vector3(); // Where the player was at the last placement
    this._eye = new THREE.Vector3();
    this._move = new THREE.Vector3();
    this._offset = new THREE.Vector3();
    this._side = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._origin = new THREE.Vector3();
    this._dir = new THREE.Vector3();
    this._ray = new THREE.Raycaster();
    this._basis = new THREE.Matrix4();
    this._tilt = new THREE.Quaternion();
  }

  reset() {
    this.stow = 1;
    this.pace = 1;
    for (const hand of this.hands) {
      hand.t = 1;
      hand.mesh.visible = false;
    }
    for (const chip of this.chips) chip.age = chip.life;
    this.chipMesh.visible = false;
  }

  update(dt, player, rock, onPick) {
    const { climber } = player;
    this._updateChips(dt);
    this._eye.copy(player.position).addScaledVector(UP, player.eyeHeight).add(climber.head);
    if (!climber.active) {
      if (this.stow < 1) this._putAway(dt);
      return;
    }
    if (this.stow > 0) {
      this.stow = 0;
      this._last.copy(player.position);
      this._move.copy(UP);
      // One pick first; the other follows on the next stride
      for (const hand of this.hands) hand.mesh.visible = false;
      this.next = this._place(this.hands[1], player, rock) ? 0 : 1;
    } else if (!climber.mantle && this._move.subVectors(player.position, this._last).length() > STRIDE) {
      this._move.normalize();
      this._last.copy(player.position);
      if (this._place(this.hands[this.next], player, rock)) this.next = 1 - this.next;
    }
    for (const hand of this.hands) this._swing(hand, dt, onPick);
    const pace = this.hands.some((hand) => hand.t < 1) ? WAIT : PULL;
    this.pace += (pace - this.pace) * Math.min(1, dt * 16);
  }

  // Starting point of a swing: low beside the player
  _hip(hand, player) {
    const { yaw } = player;
    hand.mesh.position.copy(this._eye);
    hand.mesh.position.x += Math.cos(yaw) * hand.side * 0.35 - Math.sin(yaw) * 0.45;
    hand.mesh.position.z += -Math.sin(yaw) * hand.side * 0.35 - Math.cos(yaw) * 0.45;
    hand.mesh.position.y -= 0.7;
    hand.mesh.quaternion.setFromAxisAngle(UP, yaw);
  }

  // Where to place a pick, as an offset from the eye along the rock: just ahead of the middle of the view, within reach
  _aim(player, normal, rock) {
    this._ray.set(this._eye, this._dir);
    this._ray.near = 0;
    this._ray.far = 1.9;
    const distance = this._ray.intersectObjects(rock, false)[0]?.distance ?? 1;
    const flat = Math.cos(player.pitch);
    this._offset.set(-Math.sin(player.yaw) * flat, Math.sin(player.pitch), -Math.cos(player.yaw) * flat);
    this._offset.addScaledVector(this._move, AIM_AHEAD);
    const into = -this._offset.dot(normal);
    this._offset.addScaledVector(normal, into); // Leaves the part along the rock
    if (into < 0.2) this._offset.setLength(REACH);
    else this._offset.multiplyScalar(distance / into).clampLength(0, REACH);
  }

  // Finds rock where the player is looking. Closer in when there is none, as at an edge.
  _place(hand, player, rock) {
    const { normal } = player.climber;
    this._up.copy(UP).addScaledVector(normal, -normal.y);
    if (this._up.lengthSq() < 0.02) this._up.set(1, 0, 0).addScaledVector(normal, -normal.x);
    this._up.normalize();
    this._side.crossVectors(this._up, normal);
    this._dir.copy(normal).negate();
    this._aim(player, normal, rock);
    for (const part of [1, 0.5, 0]) {
      this._origin.copy(this._eye).addScaledVector(this._offset, part).addScaledVector(this._side, hand.side * SPREAD);
      this._ray.set(this._origin, this._dir);
      this._ray.near = 0;
      this._ray.far = 1.9;
      const hit = this._ray.intersectObjects(rock, false)[0];
      if (!hit) continue;
      // A pick left far behind is out of view: swing it from the hip, not all the way from there
      if (!hand.mesh.visible || hand.mesh.position.distanceTo(this._eye) > 1.5) this._hip(hand, player);
      hand.from.copy(hand.mesh.position);
      hand.fromQuat.copy(hand.mesh.quaternion);
      hand.normal.copy(normal);
      hand.to.copy(hit.point).addScaledVector(normal, -BITE);
      this._basis.makeBasis(this._side, this._up, normal);
      hand.toQuat.setFromRotationMatrix(this._basis);
      hand.t = 0;
      hand.mesh.visible = true;
      return true;
    }
    return false;
  }

  // Wound back around the grip, then slammed into the rock
  _swing(hand, dt, onPick) {
    if (hand.t >= 1) return;
    hand.t = Math.min(1, hand.t + dt / SWING_TIME);
    const raise = Math.min(1, hand.t / WIND_UP);
    const eased = raise * raise * (3 - 2 * raise);
    const slam = Math.max(0, (hand.t - WIND_UP) / (1 - WIND_UP));
    this._tilt.setFromAxisAngle(this._side.set(1, 0, 0), 1.05 * eased * (1 - slam * slam));
    hand.mesh.quaternion.slerpQuaternions(hand.fromQuat, hand.toQuat, eased);
    this._offset.copy(GRIP).applyQuaternion(this._tilt).negate().add(GRIP).applyQuaternion(hand.mesh.quaternion);
    hand.mesh.position.lerpVectors(hand.from, hand.to, eased).add(this._offset);
    hand.mesh.quaternion.multiply(this._tilt);
    if (hand.t < 1) return;
    this._burst(hand);
    onPick?.(hand.side);
  }

  // Rock chips and a few sparks
  _burst(hand) {
    const rock = _rock.copy(ROCK).multiply(this.light.level);
    for (let i = 0; i < CHIPS_PER_HIT; i++) {
      const chip = this.chips[this._nextChip];
      const spark = i < 4;
      chip.age = 0;
      chip.life = spark ? 0.22 : 0.5 + Math.random() * 0.4;
      chip.size = spark ? 0.007 : 0.01 + Math.random() * 0.02;
      chip.position.copy(hand.to).addScaledVector(hand.normal, BITE + 0.02);
      chip.velocity.randomDirection().multiplyScalar(spark ? 2.2 : 1.1).addScaledVector(hand.normal, 0.9);
      chip.velocity.y += 0.5;
      this.chipMesh.setColorAt(this._nextChip, spark ? SPARK : rock);
      this._nextChip = (this._nextChip + 1) % this.chips.length;
    }
    this.chipMesh.instanceColor.needsUpdate = true;
  }

  _updateChips(dt) {
    let any = false;
    this.chips.forEach((chip, i) => {
      if (chip.age >= chip.life) {
        this._basis.makeScale(0, 0, 0);
      } else {
        any = true;
        chip.age += dt;
        chip.velocity.y -= 9 * dt;
        chip.position.addScaledVector(chip.velocity, dt);
        const size = chip.size * Math.max(0, 1 - (chip.age / chip.life) ** 3);
        this._basis.makeRotationFromEuler(this._spin.set(chip.age * 9 + i, chip.age * 7, i));
        this._basis.scale(this._side.setScalar(size)).setPosition(chip.position);
      }
      this.chipMesh.setMatrixAt(i, this._basis);
    });
    if (any || this.chipMesh.visible) this.chipMesh.instanceMatrix.needsUpdate = true;
    this.chipMesh.visible = any;
  }

  // Pulled out and dropped out of view
  _putAway(dt) {
    this.stow = Math.min(1, this.stow + dt / STOW_TIME);
    for (const hand of this.hands) {
      hand.t = 1;
      hand.mesh.position.addScaledVector(hand.normal, dt * 1.2);
      hand.mesh.position.y -= dt * 5;
      if (this.stow === 1) hand.mesh.visible = false;
    }
  }
}
