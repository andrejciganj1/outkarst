import * as THREE from 'three/webgpu';
import { output, positionWorld } from 'three/tsl';
import { ChunkCollider, solidsBetween } from '../collision.js';
import { addHaze } from '../haze.js';
import { scorched } from '../scorch.js';
import { CHUNK_WORLD_SIZE, VOXEL_SIZE } from '../terrainMath.js';

// Small walled places to try out a tower, with the game's own towers, player and collision code.
// They float high above the land: up there the raw terrain density is always air, so the towers' line of sight only
// ever meets the rock built here. x, z: over the spires, where the ground is neither too soft for the hook nor a cave.
export const CENTER = { x: 0, y: 1300, z: 500 };
const WALL = 45; // Height of the rim, out of reach of everything outside
const FLAT = 48; // Metres around a tower without bumps: its ramp has to meet the ground
const RIM_TOP = 25;

// Metres from the middle of the arena; +z is where the player starts, looking towards -z.
// rocks: [x, z, half width, half depth, height, turn]; roofs: the same, resting on two rocks, with the height of its underside
const PILLARS = [[-34, 46, 4, 4, 15, 0.3], [30, 58, 5, 4, 13, 1.1], [58, 14, 5, 5, 17, 0.6], [-66, 8, 5, 6, 16, 0.2], [-16, 24, 5, 3, 9, 0.1]];
const LOW = [[-12, 74, 6, 2, 1.25, 0.2], [44, 36, 6, 2, 1.25, -0.5], [-48, 26, 6, 2, 1.25, 0.7]]; // To crouch behind
const SHELTER = { rocks: [[76, 52, 2.5, 7, 6, 0], [90, 52, 2.5, 7, 6, 0]], roofs: [[83, 52, 11, 8.5, 6, 0]] };
export const ARENAS = [
  { name: 'LASER TOWER', tip: 'Change direction when the beam locks', radius: 125, towers: [['laser', 0, -50]], rocks: [...PILLARS, ...LOW] },
  { name: 'HYDRA', tip: 'Keep changing direction, or take cover', radius: 125, towers: [['hydra', 0, -50]], rocks: [...PILLARS, ...LOW] },
  { name: 'BROKEN SPIRE', tip: 'Turn sharply when a missile is close, or put rock in between', radius: 140, towers: [['spire', 0, -50]], rocks: [...PILLARS, ...SHELTER.rocks], roofs: SHELTER.roofs },
  { name: 'FORK', tip: 'Keep moving; only cover ends the beam', radius: 140, towers: [['fork', 0, -50]], rocks: [PILLARS[0], PILLARS[2], [-84, 40, 6, 5, 14, 0.4]] },
  {
    name: 'ALL FOUR', tip: 'Every kind at once', radius: 190, start: 160,
    towers: [['laser', 0, -110], ['hydra', -105, -10], ['spire', 105, -10], ['fork', 0, 25]],
    rocks: [[-40, 105, 5, 5, 16, 0.3], [42, 112, 5, 4, 14, 1.1], [-52, -58, 6, 5, 18, 0.5], [55, -62, 6, 5, 18, 0.2], [-17, 92, 6, 3, 10, 0], [-60, 60, 5, 5, 15, 0.8], [64, 58, 5, 5, 15, 0.1]],
  },
];

function hash(a, b, c = 0) {
  let h = Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(c, 974634777);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function ground(arena, x, z) {
  const nearest = Math.min(...arena.towers.map(([, tx, tz]) => Math.hypot(x - tx, z - tz)));
  const bumps = (Math.sin(x * 0.071 + 1) * Math.cos(z * 0.063) + Math.sin((x + z) * 0.031)) * 0.9;
  const rough = hash(Math.round(x), Math.round(z)) - 0.5;
  const out = THREE.MathUtils.smoothstep(Math.hypot(x, z), arena.radius, arena.radius + 11);
  return (bumps + rough * 0.7) * THREE.MathUtils.smoothstep(nearest, FLAT, FLAT + 15) * (1 - out) + (WALL + rough * 9) * out;
}

// Triangles of the ground and the rim, in metres from CENTER
function groundTriangles(arena) {
  const list = [], half = Math.ceil((arena.radius + RIM_TOP) / VOXEL_SIZE) * VOXEL_SIZE;
  const at = (x, z) => [x, ground(arena, x, z), z];
  for (let z = -half; z < half; z += VOXEL_SIZE) {
    for (let x = -half; x < half; x += VOXEL_SIZE) {
      const a = at(x, z), b = at(x + VOXEL_SIZE, z), c = at(x, z + VOXEL_SIZE), d = at(x + VOXEL_SIZE, z + VOXEL_SIZE);
      if ((x + z) % (2 * VOXEL_SIZE) === 0) list.push(...a, ...c, ...b, ...b, ...c, ...d);
      else list.push(...a, ...c, ...d, ...a, ...d, ...b);
    }
  }
  return list;
}

// A roughly hewn block
function rockTriangles([x, z, halfX, halfZ, height, turn], seed, bottom = -3) {
  const geometry = new THREE.BoxGeometry(halfX * 2, height - bottom, halfZ * 2, 2, 3, 2).toNonIndexed();
  const { position } = geometry.attributes, list = [], p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i);
    const key = [Math.round(p.x * 10), Math.round(p.y * 10), Math.round(p.z * 10)]; // The same for every triangle at this corner
    const shift = (n) => (hash(key[0] + n * 31, key[1] + seed * 57, key[2]) - 0.5) * Math.min(halfX, halfZ) * 0.35;
    p.x += shift(1);
    p.z += shift(2);
    p.applyAxisAngle(up, turn);
    list.push(p.x + x, p.y + (height + bottom) / 2, p.z + z);
  }
  geometry.dispose();
  return list;
}

// The game's colliders cover 110m each and only find triangles inside, so each gets all those that touch it
function colliders(positions) {
  const chunks = new Map();
  const cell = (v) => Math.floor(v / CHUNK_WORLD_SIZE);
  for (let t = 0; t < positions.length; t += 9) {
    const xs = [positions[t], positions[t + 3], positions[t + 6]], zs = [positions[t + 2], positions[t + 5], positions[t + 8]];
    for (let cz = cell(Math.min(...zs)); cz <= cell(Math.max(...zs)); cz++) {
      for (let cx = cell(Math.min(...xs)); cx <= cell(Math.max(...xs)); cx++) {
        const key = `${cx},${cz}`;
        if (!chunks.has(key)) chunks.set(key, { cx, cz, list: [] });
        chunks.get(key).list.push(...positions.subarray(t, t + 9));
      }
    }
  }
  return [...chunks.values()].map(({ cx, cz, list }) => new ChunkCollider(cx, cz, new Float32Array(list)));
}

let _material = null;
function rockMaterial() {
  if (_material) return _material;
  const plain = new THREE.MeshStandardNodeMaterial({ vertexColors: true, flatShading: true, roughness: 0.9, metalness: 0.05 });
  return _material = addHaze(plain, scorched(output.rgb, positionWorld)); // With the line that a Fork burns into it
}

// Stands in for the world of volumetricWorld.js, as far as the player and the towers use it
export function buildArena(arena) {
  const local = [groundTriangles(arena)];
  arena.rocks.forEach((rock, i) => local.push(rockTriangles(rock, i)));
  (arena.roofs ?? []).forEach((roof, i) => local.push(rockTriangles([...roof.slice(0, 4), roof[4] + 2, roof[5]], 90 + i, roof[4])));
  const positions = new Float32Array(local.flat());
  const colors = new Float32Array(positions.length);
  const groundEnd = local[0].length;
  for (let t = 0; t < positions.length; t += 9) {
    const shade = (t < groundEnd ? 0.1 : 0.17) * (0.75 + 0.5 * hash(t, 7)); // Patches, so that one sees how fast one moves
    for (let k = 0; k < 9; k += 3) {
      colors.set([shade, shade * 0.96, shade * 0.94], t + k);
      positions[t + k] += CENTER.x;
      positions[t + k + 1] += CENTER.y;
      positions[t + k + 2] += CENTER.z;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeVertexNormals();

  const rock = colliders(positions), solids = [];
  const towers = arena.towers.map(([kind, x, z], i) => ({ id: `studio${i}`, kind, x: CENTER.x + x, y: CENTER.y, z: CENTER.z + z }));
  const start = arena.start ?? 95;
  return {
    mesh: new THREE.Mesh(geometry, rockMaterial()),
    lasers: towers.filter(({ kind }) => kind === 'laser'),
    bolts: towers.filter(({ kind }) => kind !== 'laser'),
    spawn: { x: CENTER.x, y: CENTER.y + ground(arena, 0, start) + 0.5, z: CENTER.z + start, yaw: 0, pitch: 0.06 },
    crystals: [],
    // All of the rock is there at once, so no ray ever has to ask the terrain
    collision: { meshesNear: () => rock, loadedAlong: () => Infinity, loadedSpan: (_source, _dir, from, to) => [from, to], cx: 0, cz: 0 },
    registerExtraSolids: (meshes, x, z, radius) => solids.push({ meshes, x, z, radiusSq: radius * radius }),
    getExtraSolidsBetween: (from, to) => solidsBetween(solids, from, to),
    getCollisionMeshesNear: (x, z) => [...rock, ...solids.filter((s) => (x - s.x) ** 2 + (z - s.z) ** 2 <= s.radiusSq).flatMap((s) => s.meshes)],
    ensureChunksAround() {},
    // Nobody leaves over the rim: beyond it there is nothing to stand on
    keepInside(position) {
      const dx = position.x - CENTER.x, dz = position.z - CENTER.z;
      const over = Math.hypot(dx, dz) / (arena.radius + RIM_TOP - 8);
      if (over <= 1) return;
      position.x = CENTER.x + dx / over;
      position.z = CENTER.z + dz / over;
    },
  };
}
