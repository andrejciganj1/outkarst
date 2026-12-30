import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Shapes for the tools: smooth where they are round, with bevelled edges where they are cut.

export const v = (x, y, z) => new THREE.Vector3(x, y, z);
const X = v(1, 0, 0), Y = v(0, 1, 0);

export function place(geometry, { at = [0, 0, 0], turn = [0, 0, 0] } = {}) {
  return geometry.applyMatrix4(new THREE.Matrix4().compose(v(...at), new THREE.Quaternion().setFromEuler(new THREE.Euler(...turn)), v(1, 1, 1)));
}

// A tube along points; radii per point, squash across
export function sweep(points, radii, { sides = 16, squash = 1, side = X, caps = true, steps = 6 } = {}) {
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal'), n = (points.length - 1) * steps;
  const position = [], at = [], index = [];
  const p = v(0, 0, 0), t = v(0, 0, 0), a = v(0, 0, 0), b = v(0, 0, 0);
  let length = 0;
  const last = v(0, 0, 0);
  const ring = (u, scale) => {
    curve.getPoint(u, p);
    curve.getTangent(u, t);
    const k = Math.min(points.length - 1.0001, u * (points.length - 1)), i = Math.floor(k);
    const r = THREE.MathUtils.lerp(radii[i], radii[i + 1], k - i) * scale;
    a.copy(side).addScaledVector(t, -side.dot(t)).normalize();
    b.crossVectors(t, a);
    length += position.length ? p.distanceTo(last) : 0;
    last.copy(p);
    for (let j = 0; j <= sides; j++) {
      const w = (j / sides) * Math.PI * 2, c = Math.cos(w) * r * squash, s = Math.sin(w) * r;
      position.push(p.x + a.x * c + b.x * s, p.y + a.y * c + b.y * s, p.z + a.z * c + b.z * s);
      at.push(w, length);
    }
  };
  if (caps) ring(0, 0.001);
  for (let i = 0; i <= n; i++) ring(i / n, 1);
  if (caps) ring(1, 0.001);
  const rings = position.length / 3 / (sides + 1);
  for (let i = 0; i < rings - 1; i++) for (let j = 0; j < sides; j++) {
    const q = i * (sides + 1) + j;
    index.push(q, q + 1, q + sides + 1, q + 1, q + sides + 2, q + sides + 1);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('at', new THREE.Float32BufferAttribute(at, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

// Turned on a lathe around y; profile: [radius, height] pairs
export function turned(profile, sides = 24) {
  let outside = 0;
  for (let i = 1; i < profile.length; i++) outside += (profile[i][0] + profile[i - 1][0]) * (profile[i][1] - profile[i - 1][1]);
  if (outside < 0) profile = [...profile].reverse(); // Listed upwards, or the inside would show
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(Math.max(r, 1e-5), y)), sides);
}

// Cut from a plate that stands in the yz plane; outline: [z, y] pairs, smooth: rounded corners by a spline
export function cut(outline, thickness, { bevel = 0.003, smooth = false, holes = [] } = {}) {
  const path = (list, Kind) => {
    const pts = list.map(([z, y]) => new THREE.Vector2(-z, y));
    const shape = new Kind();
    if (smooth) shape.setFromPoints(new THREE.SplineCurve([...pts, pts[0]]).getPoints(pts.length * 6));
    else shape.setFromPoints(pts);
    return shape;
  };
  const shape = path(outline, THREE.Shape);
  shape.holes = holes.map(([z, y, r]) => { const h = new THREE.Path(); h.absarc(-z, y, r, 0, Math.PI * 2, true); return h; });
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: thickness - 2 * bevel, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 2, curveSegments: 14 });
  geometry.translate(0, 0, -thickness / 2 + bevel);
  return geometry.applyMatrix4(new THREE.Matrix4().makeBasis(v(0, 0, -1), Y, X));
}

export function box(x, y, z, bevel = 0.003) {
  const w = z / 2, h = y / 2;
  return cut([[-w, -h], [w, -h], [w, h], [-w, h]], x, { bevel });
}

// A slotted screw head on the side of something, facing x
export function screw(x, y, z, r = 0.006, dir = 1) {
  return place(turned([[0, 0.0035], [r * 0.7, 0.0034], [r, 0.002], [r, -0.003], [0, -0.003]], 14), { at: [x, y, z], turn: [0, 0, -dir * Math.PI / 2] });
}

export function group(parts, materials) {
  const g = new THREE.Group();
  for (const [name, list] of Object.entries(parts)) {
    const keep = list.some((q) => q.attributes.at) ? ['position', 'normal', 'at'] : ['position', 'normal'];
    const flat = list.map((geometry) => {
      const q = geometry.index ? geometry.toNonIndexed() : geometry.clone();
      for (const key of Object.keys(q.attributes)) if (!keep.includes(key)) q.deleteAttribute(key);
      if (keep.length > 2 && !q.attributes.at) q.setAttribute('at', new THREE.Float32BufferAttribute(new Float32Array(q.attributes.position.count * 2), 2));
      return q;
    });
    const mesh = new THREE.Mesh(mergeGeometries(flat), materials[name]);
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    g.add(mesh);
  }
  return g;
}

