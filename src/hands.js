import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import { HAND } from './handShape.js';
import { leather, skin } from './surfaces.js';

// Hands and forearms that hold the picks and the hook. One hand shape (handShape.js), closed around a handle along its
// own y axis with the wrist towards +z; what is worn on it is a part of its surface, moved outwards.

const PICK_ELBOW = new THREE.Vector3(0.34, -0.6, 0.1); // From the eye, for the right arm
const PICK_SHOULDER = new THREE.Vector3(0.36, -0.2, 0.16); // Instead of the elbow when looking down: out of view, so that no arm is seen to end
const HOOK_ELBOW = new THREE.Vector3(0.52, -0.56, -0.12);
const FILL = 1.5; // How fast new mana lights them up
const HOOK_SHOULDER = new THREE.Vector3(0.66, -0.3, 0);
const MAX_BEND = 0.95; // Radians at the wrist. A pick left behind that would take more, or is out of reach, is let go of
const ARM = 1.3; // Metres from the shoulder to the handle
const LET_GO = 9; // How fast a hand leaves the pick or comes back to it
const AWAY = new THREE.Vector3(0.7, -0.45, 0.35); // Where it goes then, out of view
const UP = new THREE.Vector3(0, 1, 0);

const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;

// The shape as plain lists, once
const base = (() => {
  const raw = new Int16Array(bytes(HAND.data)), quads = new Uint16Array(bytes(HAND.quads)), n = HAND.count, w = raw.length / n;
  const col = (k, scale) => Float32Array.from({ length: n }, (_, i) => raw[i * w + k] / scale);
  const position = new Float32Array(n * 3), rest = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
    position[i * 3 + k] = raw[i * w + k] / 45000;
    rest[i * 3 + k] = raw[i * w + 3 + k] / 45000;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  const index = [];
  for (let q = 0; q < quads.length; q += 4) index.push(quads[q], quads[q + 1], quads[q + 2], quads[q], quads[q + 2], quads[q + 3]);
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  let normal = geometry.attributes.normal.array;
  // Outwards: the widest point on +x has to face +x
  let far = 0;
  for (let i = 1; i < n; i++) if (position[i * 3] > position[far * 3]) far = i;
  const inward = normal[far * 3] < 0;
  if (inward) normal = normal.map((x) => -x);
  return { n, quads, inward, position, rest, normal, ao: col(6, 30000), along: col(7, 8000), back: col(8, 30000), finger: col(9, 6000), arm: col(10, 30000), reach: col(11, 45000) };
})();
// Where the forearm ends, from the wrist. Its edge is ragged: this is the shortest place, a corner with fewer than four squares around it
const ARM_END = (() => {
  const squares = new Uint8Array(base.n);
  for (const i of base.quads) squares[i]++;
  return base.reach.reduce((end, x, i) => (x > 0.2 && squares[i] < 3 ? Math.min(end, x) : end), Infinity);
})();
const WRIST = new THREE.Vector3(...HAND.wrist), TO_ELBOW = new THREE.Vector3(...HAND.elbow).normalize();

function finish(data, side) {
  const geometry = new THREE.BufferGeometry(), n = data.position.length / 3;
  const { index } = data;
  if (side < 0) {
    for (let i = 0; i < n; i++) data.position[i * 3] *= -1;
    for (let i = 0; i < index.length; i += 3) [index[i], index[i + 1]] = [index[i + 1], index[i]];
  }
  for (const [name, size] of [['position', 3], ['rest', 3], ['info', 4], ['reach', 1]]) {
    geometry.setAttribute(name, new THREE.Float32BufferAttribute(data[name], size));
  }
  const joint = new Uint16Array(n * 4), weight = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    joint[i * 4 + 1] = 1;
    weight[i * 4 + 1] = data.arm[i];
    weight[i * 4] = 1 - weight[i * 4 + 1];
  }
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(joint, 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(weight, 4));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

// Part of the hand's surface: where keep(i) is above 0 at all corners of a square, moved out by lift(i) metres.
// rim: closes the edge down to the skin, for things with a thickness. smooth: rounds of evening out.
function layer(keep, lift, { rim = false, smooth = 0 } = {}) {
  const { n, quads, inward } = base;
  let p = base.position;
  if (smooth) {
    const beside = Array.from({ length: n }, () => []);
    for (let q = 0; q < quads.length; q += 4) for (let k = 0; k < 4; k++) beside[quads[q + k]].push(quads[q + (k + 1) % 4]);
    for (let round = 0; round < smooth; round++) {
      const next = Float32Array.from(p);
      for (let i = 0; i < n; i++) if (beside[i].length > 2) for (let k = 0; k < 3; k++) {
        next[i * 3 + k] = p[i * 3 + k] * 0.4 + 0.6 * beside[i].reduce((sum, j) => sum + p[j * 3 + k], 0) / beside[i].length;
      }
      p = next;
    }
  }
  const out = { position: [], rest: [], info: [], reach: [], arm: [], index: [] };
  const add = (i, height) => {
    for (let k = 0; k < 3; k++) {
      out.position.push(p[i * 3 + k] + base.normal[i * 3 + k] * height);
      out.rest.push(base.rest[i * 3 + k]);
    }
    out.info.push(base.ao[i], base.along[i], base.back[i], base.finger[i]);
    out.reach.push(base.reach[i]);
    out.arm.push(base.arm[i]);
    return out.arm.length - 1;
  };
  const top = new Map(), edges = new Map();
  const at = (i) => top.get(i) ?? top.set(i, add(i, lift(i))).get(i);
  for (let q = 0; q < quads.length; q += 4) {
    let c = [quads[q], quads[q + 1], quads[q + 2], quads[q + 3]];
    if (!c.every((i) => keep(i) > 0)) continue;
    if (inward) c = c.reverse();
    const [a, b, d, e] = c.map(at);
    out.index.push(a, b, d, a, d, e);
    if (rim) c.forEach((i, k) => {
      const j = c[(k + 1) % 4], back = `${j},${i}`;
      if (edges.has(back)) edges.delete(back);
      else edges.set(`${i},${j}`, [i, j]);
    });
  }
  for (const [i, j] of edges.values()) {
    const a = add(i, lift(i)), b = add(j, lift(j)), c = add(i, 0), d = add(j, 0);
    out.index.push(b, a, c, b, c, d);
  }
  return out;
}

// Dark skin with veins that light up, and a strap around the wrist: [shape, material] pairs
function worn(light, power) {
  const { reach } = base;
  return [
    [layer(() => 1, () => 0), light.material({ surface: skin({ tone: 0x4d4a50, flush: 0x3a3442, dirt: 0.45, veins: 0x59dcff, power }) })],
    [layer((i) => Math.min(reach[i] - 0.03, 0.062 - reach[i]), () => 0.004, { smooth: 2, rim: true }), light.material({ surface: leather({ tone: 0x2a1b12, worn: 0x5a4028 }) })],
  ];
}

const _x = new THREE.Vector3(), _z = new THREE.Vector3(), _handle = new THREE.Vector3(), _basis = new THREE.Matrix4();
const _wanted = new THREE.Vector3(), _bend = new THREE.Quaternion(), _rest = new THREE.Quaternion(), _one = new THREE.Vector3(1, 1, 1), _stretch = new THREE.Matrix4();

class Arm {
  constructor(scene, layers, side, size) {
    this.side = side;
    this.size = size;
    this.root = new THREE.Group();
    this.root.scale.setScalar(size);
    const palm = new THREE.Bone();
    this.forearm = new THREE.Bone();
    this.wrist = WRIST.clone().setX(WRIST.x * side);
    this.toElbow = TO_ELBOW.clone().setX(TO_ELBOW.x * side);
    this.spin = Math.atan2(this.toElbow.x, this.toElbow.z);
    this.forearm.position.copy(this.wrist);
    this.length = ARM_END * size;
    this.held = 1; // 0 when it let go
    palm.add(this.forearm);
    this.root.add(palm);
    this.root.updateMatrixWorld(true);
    const skeleton = new THREE.Skeleton([palm, this.forearm]);
    for (const [shape, material] of layers) {
      const copy = Object.fromEntries(Object.entries(shape).map(([k, list]) => [k, [...list]]));
      const mesh = new THREE.SkinnedMesh(finish(copy, side), material);
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      this.root.add(mesh);
      mesh.updateMatrixWorld(true);
      mesh.bind(skeleton, mesh.matrixWorld);
    }
    this.forearm.matrixAutoUpdate = false;
    scene.add(this.root);
    this.root.visible = false;
  }

  // center and up: the handle in the world; elbow: where the arm comes from. Returns the bend that takes at the wrist.
  update(center, up, elbow, shortest = 1) {
    // Turned around the handle until the forearm points at the elbow, and the wrist does the rest
    _handle.copy(up).normalize();
    _z.subVectors(elbow, center);
    _z.addScaledVector(_handle, -_z.dot(_handle));
    if (_z.lengthSq() < 1e-6) return 0;
    _z.normalize().applyAxisAngle(_handle, -this.spin);
    _x.crossVectors(_handle, _z);
    this.root.quaternion.setFromRotationMatrix(_basis.makeBasis(_x, _handle, _z));
    this.root.position.copy(center);
    _wanted.copy(this.wrist).multiply(this.root.scale).applyQuaternion(this.root.quaternion).add(center).subVectors(elbow, _wanted);
    const far = Math.max(shortest, _wanted.length() / this.length); // Drawn out to reach the elbow
    _wanted.normalize().applyQuaternion(_bend.copy(this.root.quaternion).invert());
    const angle = this.toElbow.angleTo(_wanted), { x, y, z } = this.toElbow, k = far - 1;
    _bend.setFromUnitVectors(this.toElbow, _wanted);
    this.forearm.quaternion.identity().slerp(_bend, Math.min(1, MAX_BEND / Math.max(angle, 1e-3)));
    // In a swing that asks for more, the whole hand turns on the handle, or the arm would end in view
    if (angle > MAX_BEND) this.root.quaternion.multiply(_rest.identity().slerp(_bend, 1 - MAX_BEND / angle));
    _stretch.set(1 + k * x * x, k * x * y, k * x * z, 0, k * x * y, 1 + k * y * y, k * y * z, 0, k * x * z, k * y * z, 1 + k * z * z, 0, 0, 0, 0, 1);
    this.forearm.matrix.compose(this.wrist, this.forearm.quaternion, _one).multiply(_stretch);
    return angle;
  }
}

export const GRIP_RADIUS = HAND.radius;
export const PICK_HAND = 1.12, HOOK_HAND = 1; // Sizes

export class Hands {
  constructor(scene, light) {
    this.power = uniform(0); // Light in the veins
    const layers = worn(light, this.power);
    this.left = new Arm(scene, layers, -1, PICK_HAND);
    this.right = new Arm(scene, layers, 1, PICK_HAND);
    this.hook = new Arm(scene, layers, 1, HOOK_HAND);
    this._center = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._elbow = new THREE.Vector3();
    this._from = new THREE.Vector3();
    this._away = new THREE.Vector3();
  }

  // busy: a pick on its way, never let go of
  _hold(dt, arm, tool, { at, tilt }, from, { camera, yaw }, busy = true) {
    arm.root.visible = tool.visible;
    if (!tool.visible) {
      arm.held = 1;
      return;
    }
    arm.root.scale.setScalar(tool.scale.x < 0.01 ? 1e-6 : arm.size); // The tools start out at size 0 to load their shaders, and the hands with them
    this._center.copy(at).multiply(tool.scale).applyQuaternion(tool.quaternion).add(tool.position);
    this._up.set(0, Math.cos(tilt), Math.sin(tilt)).applyQuaternion(tool.quaternion);
    this._elbow.copy(from).setX(from.x * arm.side).applyAxisAngle(UP, yaw).add(camera.position);
    const bend = arm.update(this._center, this._up, this._elbow);
    const hold = busy || (bend < MAX_BEND && this._center.distanceTo(this._elbow) < ARM);
    arm.held += ((hold ? 1 : 0) - arm.held) * (1 - Math.exp(-dt * LET_GO));
    if (arm.held > 0.99) return;
    arm.root.visible = arm.held > 0.03;
    this._away.copy(AWAY).setX(AWAY.x * arm.side).applyAxisAngle(UP, yaw).add(camera.position);
    arm.update(this._center.lerp(this._away, 1 - arm.held), this._up, this._elbow, 0.2); // Folded up on the way, or it would stick out in front of the eye
  }

  update(dt, player) {
    const { picks, hook, manaLight } = player;
    this.power.value += (manaLight - this.power.value) * (1 - Math.exp(-dt * FILL));
    this._from.lerpVectors(PICK_ELBOW, PICK_SHOULDER, THREE.MathUtils.smoothstep(-player.pitch, 0, 0.5));
    [this.left, this.right].forEach((arm, i) => {
      const { mesh, t } = picks.hands[i];
      this._hold(dt, arm, mesh, picks.grip, this._from, player, t < 1);
    });
    this._hold(dt, this.hook, hook.launcher, hook.grip, this._from.lerpVectors(HOOK_ELBOW, HOOK_SHOULDER, THREE.MathUtils.smoothstep(-player.pitch, 0.9, 1.3)), player);
  }
}
