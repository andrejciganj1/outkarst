import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Hands and forearms that hold the picks and the hook. A hand closes around a handle that runs along its own y axis,
// with the wrist towards +z; it is built as a right hand and mirrored for the left.

const FOREARM = 0.46; // Long enough to leave the picture
const FINGERS = [[0.034, 1], [0.0115, 1.06], [-0.0115, 1], [-0.033, 0.86]]; // Height on the handle, length
const ELBOW = new THREE.Vector3(0.3, -0.62, 0.12); // From the eye, for the right arm
const HOOK_ELBOW = new THREE.Vector3(0.5, -0.58, -0.1);
const UP = new THREE.Vector3(0, 1, 0);

const v = (x, y, z) => new THREE.Vector3(x, y, z);

// --- Shapes. All are plain triangles with positions only, so that they can be merged ---
const bare = (geometry) => {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  flat.deleteAttribute('uv');
  return flat;
};

function limb(a, b, ra, rb = ra, sides = 8, squash = 1) {
  const dir = b.clone().sub(a), length = dir.length();
  const geometry = new THREE.CylinderGeometry(rb, ra, length, sides, 1);
  geometry.rotateY(Math.PI / sides);
  geometry.scale(squash, 1, 1);
  geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, dir.normalize()));
  return bare(geometry.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2));
}

// Between a ball (power 2) and a box (high power)
function lump(center, rx, ry, rz, power = 2, detail = 1) {
  const geometry = new THREE.IcosahedronGeometry(1, detail);
  const p = geometry.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = (Math.abs(x) ** power + Math.abs(y) ** power + Math.abs(z) ** power) ** (-1 / power);
    p.setXYZ(i, center.x + x * k * rx, center.y + y * k * ry, center.z + z * k * rz);
  }
  geometry.computeVertexNormals();
  return bare(geometry);
}

function chain(points, radii, sides = 7) {
  const parts = [];
  points.forEach((point, i) => {
    parts.push(lump(point, radii[i], radii[i], radii[i]));
    if (i > 0) parts.push(limb(points[i - 1], point, radii[i - 1], radii[i], sides));
  });
  return parts;
}

// Joints of a finger closed around a handle of radius r
function fingerJoints(r, thick, y, length) {
  const R = r + thick;
  const at = (deg, k, dy = 0) => v(Math.cos(deg * Math.PI / 180) * R * k, y + dy, -Math.sin(deg * Math.PI / 180) * R * k);
  return [at(38, 1.42 * length), at(92, 1.22 * length), at(156, 1.14), at(226, 1.1)];
}
function thumbJoints(r, thick) {
  return [v(r + 0.014, 0.012, 0.048), v(r * 0.55, 0.043, r + thick + 0.017), v(-r * 0.75, 0.056, r * 0.55 + thick + 0.004), v(-r - thick * 0.9, 0.057, -0.008)];
}
const wristAt = (r) => v(r + 0.01, -0.006, 0.072);

// Plain hand: palm, fingers, thumb. swell makes it a glove.
function hand(r, thick, swell = 0) {
  const parts = [lump(v(r + 0.017, 0.001, 0.012), 0.02 + swell, 0.047 + swell, 0.05 + swell, 3.4, 2)];
  const t = thick + swell * 0.7;
  for (const [y, length] of FINGERS) parts.push(...chain(fingerJoints(r, thick, y, length), [t * 1.12, t * 1.06, t * 1.0, t * 0.96]));
  parts.push(...chain(thumbJoints(r, thick), [t * 1.75, t * 1.3, t * 1.12, t * 0.92]));
  parts.push(limb(v(r + 0.016, 0, 0.04), wristAt(r), 0.031 + swell, 0.027 + swell, 9), lump(wristAt(r), 0.027 + swell, 0.029 + swell, 0.027 + swell));
  return parts;
}

// Forearm along +z from the wrist
const along = (z, x = 0, y = 0) => v(x, y, z);
const armRadius = (z) => 0.0265 + 0.028 * THREE.MathUtils.smoothstep(z, 0.02, 0.26);
function bareArm(from = 0, to = FOREARM, extra = 0) {
  const parts = [];
  const n = 6;
  for (let i = 0; i < n; i++) {
    const a = from + (to - from) * i / n, b = from + (to - from) * (i + 1) / n;
    parts.push(limb(along(a), along(b), armRadius(a) + extra, armRadius(b) + extra, 10));
  }
  return parts;
}
// A band around the arm, tilted a little so that windings look wound by hand
function band(z, width, extra, tilt = 0, turn = 0) {
  const r = armRadius(z) + extra;
  const geometry = new THREE.CylinderGeometry(r * 1.01, r, width, 11, 1);
  geometry.rotateY(turn);
  geometry.rotateX(Math.PI / 2 + tilt);
  geometry.rotateZ(turn);
  return bare(geometry.translate(0, 0, z));
}
function plate(center, sx, sy, sz, rotation) {
  const geometry = new THREE.BoxGeometry(sx, sy, sz);
  geometry.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(rotation));
  return bare(geometry.translate(center.x, center.y, center.z));
}

// --- Styles. Each gives { hand: { material: parts }, arm: { material: parts } } for a handle of radius r ---
export const STYLES = {
  // Leather gloves and a worn coat sleeve
  climber(r) {
    const thick = 0.0125, leather = hand(r, thick, 0.002), pads = [];
    for (const [y, length] of FINGERS) {
      const [knuckle, middle] = fingerJoints(r, thick, y, length);
      pads.push(lump(knuckle.clone().multiplyScalar(1.08).setY(y), 0.0135, 0.0095, 0.0135, 3), lump(middle.clone().multiplyScalar(1.12).setY(y), 0.0095, 0.0085, 0.0095, 3));
    }
    pads.push(lump(v(r + 0.036, 0.002, 0.014), 0.006, 0.031, 0.029, 4, 2));
    const folds = [];
    const steps = [[0.075, 0.012], [0.1, 0.021], [0.125, 0.013], [0.155, 0.023], [0.185, 0.015], [0.225, 0.025], [0.26, 0.017], [0.31, 0.026], [0.36, 0.02], [FOREARM, 0.028]];
    for (let i = 1; i < steps.length; i++) {
      const [a, ea] = steps[i - 1], [b, eb] = steps[i];
      folds.push(limb(along(a), along(b), armRadius(a) + ea, armRadius(b) + eb, 11));
    }
    return {
      hand: { leather, pads },
      arm: { leather: [limb(along(-0.01), along(0.085), 0.03, 0.043, 11)], pads: [band(0.03, 0.02, 0.011, 0.06), plate(along(0.03, 0.036), 0.014, 0.024, 0.024, new THREE.Euler())], cloth: folds },
      looks: { leather: { color: 0x55301c, roughness: 0.7, emissive: 0x150b06 }, pads: { color: 0x1f1a18, roughness: 0.85, emissive: 0x090706 }, cloth: { color: 0x5e4a36, roughness: 1, emissive: 0x15100b } },
    };
  },
  // Bare fingers, palms and forearms wound in cloth
  wrapped(r) {
    const thick = 0.0112, skin = hand(r, thick), cloth = [];
    cloth.push(lump(v(r + 0.017, 0.003, 0.008), 0.0225, 0.026, 0.046, 5, 2), lump(v(r + 0.0165, -0.022, 0.018), 0.0235, 0.016, 0.043, 5, 2));
    cloth.push(limb(v(r + 0.0155, 0.004, 0.034), v(r + 0.0135, -0.004, 0.062), 0.0345, 0.031, 10));
    for (const i of [1, 2]) {
      const [a, b] = fingerJoints(r, thick, ...FINGERS[i]);
      cloth.push(limb(a.clone().lerp(b, 0.22), a.clone().lerp(b, 0.8), thick * 1.25, thick * 1.2, 8));
    }
    const [t0, t1] = thumbJoints(r, thick);
    cloth.push(limb(t0.clone().lerp(t1, -0.1), t0.clone().lerp(t1, 0.75), thick * 2, thick * 1.55, 8));
    const windings = [];
    for (let i = 0; i < 13; i++) windings.push(band(0.004 + i * 0.0225, 0.026, 0.0035 + (i % 3) * 0.0012, 0.16 * Math.sin(i * 2.3), i * 0.7));
    windings.push(limb(along(0.03, 0.03, 0.012), along(0.085, 0.052, -0.02), 0.004, 0.007, 4)); // A loose end
    return {
      hand: { skin, cloth },
      arm: { skin: bareArm(), cloth: windings },
      looks: { skin: { color: 0xa06f4e, roughness: 0.7, emissive: 0x1c110b }, cloth: { color: 0xb5a88c, roughness: 1, emissive: 0x1e1b15 } },
    };
  },
  // Steel plates over a dark suit, from the same workshop as the tools
  armoured(r) {
    const thick = 0.0118, suit = hand(r, thick), steel = [], light = [];
    for (const [y, length] of FINGERS) {
      const joints = fingerJoints(r, thick, y, length);
      for (let i = 0; i < 3; i++) {
        const middle = joints[i].clone().lerp(joints[i + 1], 0.5), run = joints[i + 1].clone().sub(joints[i]);
        const out = v(middle.x, 0, middle.z).normalize();
        middle.addScaledVector(out, thick * 0.75);
        steel.push(plate(middle, run.length() * 0.8, 0.0185, thick * 0.95, new THREE.Euler(0, Math.atan2(-run.z, run.x), 0)));
      }
    }
    steel.push(plate(v(r + 0.038, 0.002, 0.012), 0.011, 0.08, 0.062, new THREE.Euler(0, 0.12, 0)), plate(v(r + 0.045, 0.002, 0.014), 0.007, 0.05, 0.036, new THREE.Euler(0, 0.12, 0)));
    const [t0, t1, t2] = thumbJoints(r, thick);
    for (const [a, b] of [[t0, t1], [t1, t2]]) steel.push(limb(a.clone().lerp(b, 0.2).add(v(0, 0.004, 0.003)), a.clone().lerp(b, 0.85).add(v(0, 0.004, 0.003)), thick * 1.5, thick * 1.3, 6));
    light.push(plate(v(r + 0.0495, 0.002, 0.014), 0.002, 0.034, 0.006, new THREE.Euler(0, 0.12, 0)));
    const shell = [
      limb(along(0.03), along(0.05), 0.036, 0.045, 8), limb(along(0.05), along(0.15), 0.043, 0.055, 8),
      limb(along(0.165), along(0.29), 0.053, 0.068, 8), limb(along(0.3), along(FOREARM), 0.063, 0.072, 8),
      plate(along(0.115, 0.045, 0.012), 0.016, 0.036, 0.1, new THREE.Euler(0, 0.12, 0)),
    ];
    return {
      hand: { suit, steel, light },
      arm: { suit: bareArm(-0.01, FOREARM, 0.005), steel: shell, light: [limb(along(0.153), along(0.162), 0.0535, 0.0535, 8), plate(along(0.115, 0.0538, 0.012), 0.002, 0.007, 0.07, new THREE.Euler(0, 0.12, 0))] },
      looks: { suit: { color: 0x30343d, roughness: 0.8, emissive: 0x0f1218 }, steel: { color: 0x8794a3, metalness: 0.35, roughness: 0.45, emissive: 0x212e3b }, light: { glow: 0x7ce8ff } },
    };
  },
  // Bare, ash-grey skin with mana glowing in the veins
  mana(r) {
    const thick = 0.0112, skin = hand(r, thick), veins = [];
    const onBack = (y, z) => v(r + 0.0385, y, z);
    for (const [y, length] of FINGERS) {
      const joints = fingerJoints(r, thick, y, length).map((j, i) => j.add(v(j.x, 0, j.z).normalize().multiplyScalar(thick * [1.02, 0.95, 0.88, 0.8][i])));
      veins.push(limb(onBack(y * 0.45, 0.03), onBack(y * 0.85, 0.0), 0.0022, 0.0018, 5), limb(onBack(y * 0.85, 0.0), joints[0], 0.0018, 0.0018, 5));
      veins.push(limb(joints[0], joints[1], 0.0018, 0.0016, 5), limb(joints[1], joints[2], 0.0016, 0.0013, 5));
    }
    const [t0, t1, t2] = thumbJoints(r, thick).map((j) => j.add(v(0, 0.007, 0.0125)));
    veins.push(limb(t0, t1, 0.002, 0.0018, 5), limb(t1, t2, 0.0018, 0.001, 5));
    const arm = [];
    for (let k = 0; k < 4; k++) {
      let last = null;
      for (let i = 0; i <= 9; i++) {
        const z = -0.012 + i * 0.05, a = k * 1.55 - 0.7 + Math.sin(i * 1.9 + k * 2.1) * 0.24, R = armRadius(z) * 0.985 + 0.0008;
        const point = v(Math.cos(a) * R, Math.sin(a) * R, z);
        if (last) arm.push(limb(last, point, 0.0024, 0.0024, 5));
        last = point;
      }
    }
    return {
      hand: { skin, veins },
      arm: { skin: bareArm(), cord: [band(0.045, 0.014, 0.005, 0.12), band(0.066, 0.01, 0.0045, -0.1)], veins: arm },
      looks: { skin: { color: 0x59606e, roughness: 0.6, emissive: 0x10131a }, cord: { color: 0x3a2c22, roughness: 1, emissive: 0x0d0906 }, veins: { glow: 0x7ce8ff } },
    };
  },
};

function assemble(parts, materials) {
  const group = new THREE.Group();
  for (const [name, list] of Object.entries(parts)) {
    const mesh = new THREE.Mesh(mergeGeometries(list), materials[name]);
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();
const _handle = new THREE.Vector3(), _basis = new THREE.Matrix4();

class Arm {
  constructor(scene, light, style, side, r, size) {
    this.side = side;
    this.size = size;
    const { hand: handParts, arm, looks } = STYLES[style](r / size);
    const materials = Object.fromEntries(Object.entries(looks).map(([name, look]) => [name, look.glow
      ? new THREE.MeshBasicMaterial({ color: look.glow, side: THREE.DoubleSide }) : light.material({ ...look, side: THREE.DoubleSide })]));
    this.hand = assemble(handParts, materials);
    this.arm = assemble(arm, materials);
    this.wrist = wristAt(r / size);
    this.hand.scale.set(side * size, size, size);
    this.arm.scale.set(side * size, size, size);
    scene.add(this.hand, this.arm);
    this.show(false);
  }

  show(visible) {
    this.hand.visible = this.arm.visible = visible;
  }

  // center and up: the handle in the world; elbow: where the arm comes from
  update(center, up, elbow) {
    // Turned around the handle until the wrist is on the elbow's side
    _handle.copy(up).normalize();
    _z.subVectors(elbow, center);
    _z.addScaledVector(_handle, -_z.dot(_handle));
    if (_z.lengthSq() < 1e-6) return;
    _z.normalize();
    _x.crossVectors(_handle, _z);
    this.hand.quaternion.setFromRotationMatrix(_basis.makeBasis(_x, _handle, _z));
    this.hand.position.copy(center);
    this.arm.position.copy(this.wrist).multiply(this.hand.scale).applyQuaternion(this.hand.quaternion).add(center);
    _z.subVectors(elbow, this.arm.position).normalize();
    _x.crossVectors(_handle, _z).normalize();
    this.arm.quaternion.setFromRotationMatrix(_basis.makeBasis(_x, _y.crossVectors(_z, _x), _z));
  }

  dispose() {
    for (const group of [this.hand, this.arm]) {
      group.removeFromParent();
      for (const mesh of group.children) mesh.geometry.dispose();
    }
  }
}

const PICK_GRIP = new THREE.Vector3(0, -0.345, 0.262), PICK_TILT = -0.08;
const HOOK_GRIP = new THREE.Vector3(0, -0.105, 0.132), HOOK_TILT = 0.3;

export class Hands {
  constructor(scene, light, style) {
    this.left = new Arm(scene, light, style, -1, 0.0275, 1.15);
    this.right = new Arm(scene, light, style, 1, 0.0275, 1.15);
    this.hook = new Arm(scene, light, style, 1, 0.0205, 1);
    this._center = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._elbow = new THREE.Vector3();
  }

  _hold(arm, tool, grip, tilt, from, camera, yaw) {
    arm.show(tool.visible);
    if (!tool.visible) return;
    this._center.copy(grip).multiply(tool.scale).applyQuaternion(tool.quaternion).add(tool.position);
    this._up.set(0, Math.cos(tilt), Math.sin(tilt)).applyQuaternion(tool.quaternion);
    this._elbow.copy(from).setX(from.x * arm.side).applyAxisAngle(UP, yaw).add(camera.position);
    arm.update(this._center, this._up, this._elbow);
  }

  update(player) {
    const { picks, hook, camera, yaw } = player;
    this._hold(this.left, picks.hands[0].mesh, PICK_GRIP, PICK_TILT, ELBOW, camera, yaw);
    this._hold(this.right, picks.hands[1].mesh, PICK_GRIP, PICK_TILT, ELBOW, camera, yaw);
    this._hold(this.hook, hook.launcher, HOOK_GRIP, HOOK_TILT, HOOK_ELBOW, camera, yaw);
  }

  dispose() {
    for (const arm of [this.left, this.right, this.hook]) arm.dispose();
  }
}
