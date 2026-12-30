import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import { HAND } from './handShape.js';
import { bandage, cloth, handSteel, leather, skin } from './surfaces.js';

// Hands and forearms that hold the picks and the hook. One hand shape (handShape.js), closed around a handle along its
// own y axis with the wrist towards +z, is worn in different ways: each layer is a part of its surface, moved outwards.

const PICK_ELBOW = new THREE.Vector3(0.34, -0.6, 0.1); // From the eye, for the right arm
const HOOK_ELBOW = new THREE.Vector3(0.52, -0.56, -0.12);
const FILL = 1.5; // How fast new mana lights them up
const MAX_BEND = 0.75; // Radians at the wrist
const UP = new THREE.Vector3(0, 1, 0);
const smoothstep = THREE.MathUtils.smoothstep;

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
const WRIST = new THREE.Vector3(...HAND.wrist), TO_ELBOW = new THREE.Vector3(...HAND.elbow).normalize();

// Middle and radius of the forearm at some distances from the wrist, for sleeves
const armRings = [0, 0.03, 0.06, 0.1, 0.15, 0.2, 0.26, 0.33, 0.4].map((s) => {
  const middle = new THREE.Vector3(), p = new THREE.Vector3();
  const near = [];
  for (let i = 0; i < base.n; i++) if (Math.abs(base.reach[i] - s) < 0.022 && base.finger[i] < 0.1) near.push(i);
  for (const i of near) middle.add(p.fromArray(base.position, i * 3));
  middle.divideScalar(near.length);
  const axis = WRIST.clone().addScaledVector(TO_ELBOW, s);
  axis.addScaledVector(TO_ELBOW, middle.clone().sub(axis).dot(TO_ELBOW) * 0);
  middle.sub(WRIST);
  middle.addScaledVector(TO_ELBOW, s - middle.dot(TO_ELBOW)).add(WRIST);
  let r = 0;
  for (const i of near) {
    p.fromArray(base.position, i * 3).sub(middle);
    r = Math.max(r, p.addScaledVector(TO_ELBOW, -p.dot(TO_ELBOW)).length());
  }
  return { s, middle, r };
});
function armAt(s) {
  let i = 0;
  while (i < armRings.length - 2 && s > armRings[i + 1].s) i++;
  const a = armRings[i], b = armRings[i + 1], t = (s - a.s) / (b.s - a.s);
  return { middle: a.middle.clone().lerp(b.middle, t), r: Math.max(0.02, THREE.MathUtils.lerp(a.r, b.r, Math.min(1, t))) };
}

function finish(data, side) {
  const geometry = new THREE.BufferGeometry(), n = data.position.length / 3;
  const { index } = data;
  if (side < 0) {
    for (let i = 0; i < n; i++) data.position[i * 3] *= -1;
    for (let i = 0; i < index.length; i += 3) [index[i], index[i + 1]] = [index[i + 1], index[i]];
  }
  for (const [name, size] of [['position', 3], ['rest', 3], ['info', 4], ['reach', 1], ['at', 2], ['shade', 1]]) {
    if (data[name]) geometry.setAttribute(name, new THREE.Float32BufferAttribute(data[name], size));
  }
  const joint = new Uint16Array(n * 4), weight = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    joint[i * 4 + 1] = 1;
    weight[i * 4 + 1] = data.arm ? data.arm[i] : 1;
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
function layer(keep, lift, { rim = false, smooth = 0, inner = 0 } = {}) {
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
    const a = add(i, lift(i)), b = add(j, lift(j)), c = add(i, inner), d = add(j, inner);
    out.index.push(b, a, c, b, c, d);
  }
  return out;
}

// A sleeve with folds, open towards the hand
function sleeve({ from, wide, folds }) {
  const out = { position: [], at: [], shade: [], index: [] }, AROUND = 72, ALONG = 70, LENGTH = 0.36;
  const a = new THREE.Vector3().crossVectors(UP, TO_ELBOW).normalize(), b = new THREE.Vector3().crossVectors(TO_ELBOW, a), p = new THREE.Vector3();
  for (let i = -8; i <= ALONG; i++) {
    const inside = i < 0, s = Math.abs(i) / ALONG * LENGTH; // The first rings go back in, so that the opening has a thickness
    const { middle, r } = armAt(from + s);
    for (let j = 0; j <= AROUND; j++) {
      const w = (j / AROUND) * Math.PI * 2, x = Math.cos(w), y = Math.sin(w);
      const ripple = Math.sin(s * 150 + Math.sin(w * 2 + 1) * 1.6 + Math.sin(w * 3) * 0.7) * 0.5 + Math.sin(s * 83 - Math.sin(w + 2) * 2.2) * 0.6 + Math.sin(w * 5 + s * 40) * 0.25;
      const loose = smoothstep(s, 0.01, 0.05);
      const radius = r + wide + ripple * folds * loose + Math.sin(w * 3 + 0.5) * 0.0018 - (inside ? 0.0035 : 0) + (y < 0 ? -y * 0.006 * loose : 0);
      p.copy(middle).addScaledVector(TO_ELBOW, 0).addScaledVector(a, x * radius).addScaledVector(b, y * radius);
      out.position.push(p.x, p.y, p.z);
      out.at.push(w * 0.055, inside ? 0.03 : s);
      out.shade.push(inside ? 0.12 : THREE.MathUtils.clamp(0.78 + ripple * 0.3 * loose, 0.3, 1));
    }
  }
  const row = AROUND + 1;
  for (let i = 0; i < ALONG + 8; i++) for (let j = 0; j < AROUND; j++) {
    const q = i * row + j;
    out.index.push(q, q + row, q + 1, q + 1, q + row, q + row + 1);
  }
  return out;
}

const { along, back, finger, reach } = base;
const nearJoint = (i) => Math.max(0, 1 - Math.min(Math.abs(along[i] - 1), Math.abs(along[i] - 2), Math.abs(along[i])) / 0.2);

// --- What can be worn: { layer: [shape, material] } ---
export const STYLES = {
  leather: (light) => ({
    glove: [layer((i) => 0.075 - reach[i], (i) => 0.0017 + 0.004 * smoothstep(reach[i], -0.005, 0.05), { smooth: 2, rim: true }), light.material({ surface: leather() })],
    pads: [layer((i) => (finger[i] < 0.02 && along[i] < -0.9 ? Math.min(back[i] - 0.62, -0.022 - reach[i], reach[i] + 0.079) : -1), () => 0.0042, { smooth: 2, rim: true }), light.material({ surface: leather({ tone: 0x2c1b12, worn: 0x5a3d28, stitches: false }) })],
    strap: [layer((i) => Math.min(reach[i] - 0.006, 0.026 - reach[i]), () => 0.0062, { smooth: 2, rim: true }), light.material({ surface: leather({ tone: 0x21150e, worn: 0x4a3424, stitches: false }) })],
    sleeve: [sleeve({ from: 0.05, wide: 0.0095, folds: 0.0032 }), light.material({ surface: cloth(), side: THREE.DoubleSide })],
  }),
  wrapped: (light) => ({
    skin: [layer(() => 1, () => 0), light.material({ surface: skin() })],
    cloth: [layer((i) => (finger[i] < 0.02 ? 1 : (finger[i] < 1.5 ? 1.25 : 0.55) - along[i]), (i) => 0.0019 + 0.0011 * (((reach[i] + base.rest[i * 3] * 0.16) / 0.021 + 90) % 1), { rim: true }), light.material({ surface: bandage(), side: THREE.DoubleSide })],
  }),
  armoured: (light) => {
    const plates = (keep, lift) => layer(keep, lift, { rim: true, smooth: 1, inner: 0.001 });
    return {
      glove: [layer(() => 1, () => 0.0013, { smooth: 2 }), light.material({ surface: leather({ tone: 0x16171a, worn: 0x34343a }) })],
      plates: [plates((i) => (finger[i] > 0.6 ? Math.min(back[i] - (finger[i] < 1.5 ? 0.42 : 0.2), 0.5 - nearJoint(i), along[i] - 0.08) : -1), (i) => 0.0036 + 0.0014 * back[i]), light.material({ surface: handSteel({ tone: 0x5d646c, rust: 0.3 }) })],
      back: [plates((i) => (finger[i] < 0.02 ? Math.min(back[i] - 0.45, -0.018 - reach[i], reach[i] + 0.085) : -1), (i) => 0.0052 + 0.002 * back[i]), light.material({ surface: handSteel({ tone: 0x5d646c, rust: 0.3 }) })],
      bracer: [plates((i) => (Math.abs(reach[i] - 0.115) < 0.006 ? -1 : reach[i] - 0.034), (i) => 0.0068 + 0.0035 * smoothstep(reach[i], 0.055, 0.036) + 0.002 * smoothstep(reach[i], 0.1, 0.13)), light.material({ surface: handSteel({ tone: 0x5d646c, paint: 0x2b3138, chips: 0.5, rust: 0.2 }), side: THREE.DoubleSide })],
    };
  },
  mana: (light, power) => ({
    skin: [layer(() => 1, () => 0), light.material({ surface: skin({ tone: 0x4d4a50, flush: 0x3a3442, dirt: 0.45, veins: 0x59dcff, power }) })],
    strap: [layer((i) => Math.min(reach[i] - 0.03, 0.062 - reach[i]), () => 0.004, { smooth: 2, rim: true }), light.material({ surface: leather({ tone: 0x2a1b12, worn: 0x5a4028, stitches: false }) })],
  }),
};

const _x = new THREE.Vector3(), _z = new THREE.Vector3(), _handle = new THREE.Vector3(), _basis = new THREE.Matrix4();
const _wanted = new THREE.Vector3(), _bend = new THREE.Quaternion(), _none = new THREE.Quaternion();

class Arm {
  constructor(scene, worn, side, size) {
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
    palm.add(this.forearm);
    this.root.add(palm);
    this.root.updateMatrixWorld(true);
    const skeleton = new THREE.Skeleton([palm, this.forearm]);
    for (const [shape, material] of Object.values(worn)) {
      const copy = Object.fromEntries(Object.entries(shape).map(([k, list]) => [k, [...list]]));
      const mesh = new THREE.SkinnedMesh(finish(copy, side), material);
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      this.root.add(mesh);
      mesh.updateMatrixWorld(true);
      mesh.bind(skeleton, mesh.matrixWorld);
    }
    scene.add(this.root);
    this.root.visible = false;
  }

  // center and up: the handle in the world; elbow: where the arm comes from
  update(center, up, elbow) {
    // Turned around the handle until the forearm points at the elbow, and the wrist does the rest
    _handle.copy(up).normalize();
    _z.subVectors(elbow, center);
    _z.addScaledVector(_handle, -_z.dot(_handle));
    if (_z.lengthSq() < 1e-6) return;
    _z.normalize().applyAxisAngle(_handle, -this.spin);
    _x.crossVectors(_handle, _z);
    this.root.quaternion.setFromRotationMatrix(_basis.makeBasis(_x, _handle, _z));
    this.root.position.copy(center);
    _wanted.copy(this.wrist).multiply(this.root.scale).applyQuaternion(this.root.quaternion).add(center).subVectors(elbow, _wanted);
    _wanted.normalize().applyQuaternion(_bend.copy(this.root.quaternion).invert());
    const angle = this.toElbow.angleTo(_wanted);
    _bend.setFromUnitVectors(this.toElbow, _wanted);
    this.forearm.quaternion.copy(_none).slerp(_bend, Math.min(1, MAX_BEND / Math.max(angle, 1e-3)));
  }
}

export const GRIP_RADIUS = HAND.radius;
export const PICK_HAND = 1.12, HOOK_HAND = 1; // Sizes

export class Hands {
  constructor(scene, light, style = 'mana') {
    this.power = uniform(0); // Light in the veins
    const worn = STYLES[style](light, this.power);
    this.left = new Arm(scene, worn, -1, PICK_HAND);
    this.right = new Arm(scene, worn, 1, PICK_HAND);
    this.hook = new Arm(scene, worn, 1, HOOK_HAND);
    this._center = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._elbow = new THREE.Vector3();
  }

  _hold(arm, tool, { at, tilt }, from, camera, yaw) {
    arm.root.visible = tool.visible;
    if (!tool.visible) return;
    arm.root.scale.setScalar(tool.scale.x < 0.01 ? 1e-6 : arm.size); // The hook starts out at size 0 to load its shaders, and the hands with it
    this._center.copy(at).multiply(tool.scale).applyQuaternion(tool.quaternion).add(tool.position);
    this._up.set(0, Math.cos(tilt), Math.sin(tilt)).applyQuaternion(tool.quaternion);
    this._elbow.copy(from).setX(from.x * arm.side).applyAxisAngle(UP, yaw).add(camera.position);
    arm.update(this._center, this._up, this._elbow);
  }

  update(dt, { picks, hook, camera, yaw, manaLight }) {
    this.power.value += (manaLight - this.power.value) * (1 - Math.exp(-dt * FILL));
    this._hold(this.left, picks.hands[0].mesh, picks.grip, PICK_ELBOW, camera, yaw);
    this._hold(this.right, picks.hands[1].mesh, picks.grip, PICK_ELBOW, camera, yaw);
    this._hold(this.hook, hook.launcher, hook.grip, HOOK_ELBOW, camera, yaw);
  }

  dispose() {
    for (const arm of [this.left, this.right, this.hook]) {
      arm.root.removeFromParent();
      for (const mesh of arm.root.children) mesh.geometry?.dispose();
    }
  }
}
