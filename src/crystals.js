import * as THREE from 'three/webgpu';
import { mix, normalFlat, positionWorld, vec3 } from 'three/tsl';
import { CAVE_TRAILS } from './caveTrails.js';
import { CAVES, cavernAt, sampleColumnContext, sampleWorldDensityWithColumn, tallCavernAt, WORLD_HALF_X } from './terrainMath.js';

// Crystals light the caverns; the tunnels between them stay dark. How much of their light reaches the rock, and how much
// daylight, is worked out on the GPU whenever terrain is built (caveLight in gpuTerrain.js) and drawn by the terrain material.

export const CRYSTAL_REACH = 90; // Metres
const CELL = 100, SPAN = 22, SLOTS = 8; // The table the GPU looks them up in, around one ring (just under the 64 KB a uniform may have)
export const CRYSTAL_TABLE = { CELL, SPAN, SLOTS, SIZE: 4 + SPAN * SPAN * SLOTS * 4 };

// Blue where the caves begin at the canyons, green towards the spires, so that the colour tells how far through one is
export const crystalColor = () => {
  const p = positionWorld;
  const t = p.z.smoothstep(1700, 2900).mul(p.z.smoothstep(3800, 4300).oneMinus());
  return mix(vec3(0.10, 1, 0.34), vec3(0.16, 0.46, 1), t);
};

// The same for the lights of the crystals outside
export function setCrystalLight(color, z) {
  const t = smoothstep(z, 1700, 2900) * (1 - smoothstep(z, 3800, 4300));
  return color.setRGB(0.10 + 0.06 * t, 1 - 0.54 * t, 0.34 + 0.66 * t);
}
const smoothstep = THREE.MathUtils.smoothstep;

// The floor below y in thick rock, or null if there is none or y is not in the open
function floorBelow(x, y, z, col) {
  const solid = (h) => sampleWorldDensityWithColumn(x, h, z, col) > 0;
  if (solid(y) || solid(y - 3)) return null;
  for (let h = y - 4; h > y - 16; h--) {
    if (!solid(h)) continue;
    let lo = h, hi = h + 1;
    for (let k = 0; k < 4; k++) {
      const mid = (lo + hi) / 2;
      if (solid(mid)) lo = mid; else hi = mid;
    }
    return solid(lo - 2) && solid(lo - 5) ? lo : null; // Thin rock is pruned from the terrain
  }
  return null;
}

// One or two clusters on the floor of every cavern, and some in the great hall
export function caveCrystals() {
  const found = [];
  const tryAt = (x, z, upper, inHall, size = 1) => {
    const col = sampleColumnContext(x, z);
    const c = col.cave;
    if (!c || col.weights.caves < 0.47 || (!inHall && c.hall < 100) || c.court < 75) return false;
    const y = floorBelow(x, col.macroY + (upper ? c.upper : c.floor) + 8, z, col);
    if (y === null || found.some((o) => Math.hypot(o.x - x, o.y - y, o.z - z) < 24)) return false;
    found.push({ x, y, z, size });
    return true;
  };
  for (const degrees of [0, 60, 120, 180, 240, 300]) {
    const a = degrees * Math.PI / 180;
    tryAt(CAVES.HALL_X + Math.cos(a) * 62, CAVES.HALL_Z + Math.sin(a) * 62, false, true, 2.6);
  }
  const wide = Math.ceil(WORLD_HALF_X / CAVES.CELL);
  // Bright ones in the tall caverns, on the floor and on the gallery
  for (let j = 4; j < 45; j++) {
    for (let i = -wide; i < wide; i++) {
      const tall = tallCavernAt(i, j);
      if (!tall) continue;
      for (const [turn, r, upper] of [[0.12, 36, false], [0.45, 36, false], [0.78, 36, false], [0.2, 51, true], [0.7, 51, true]]) {
        const a = (tall.turn + turn) * Math.PI * 2;
        tryAt(tall.x + Math.cos(a) * r, tall.z + Math.sin(a) * r, upper, false, 1.25);
      }
    }
  }
  for (const upper of [false, true]) {
    for (let j = 4; j < 45; j++) {
      for (let i = -wide; i < wide; i++) {
        const cavern = cavernAt(i, j, upper);
        if (!cavern) continue;
        const [x, z] = cavern.place(0, 0);
        if (!upper && tallCavernAt(i, j)) continue;
        if (!(sampleColumnContext(x, z).weights.caves > 0.4)) continue;
        let wanted = cavern.radius > 42 ? 2 : 1;
        for (let k = 0; k < 6 && wanted > 0; k++) {
          const a = i * 2.4 + j * 1.7 + k * (Math.PI + 0.7), r = cavern.radius * 0.58;
          if (tryAt(...cavern.place(Math.cos(a) * r, Math.sin(a) * r), upper, false)) wanted--;
        }
      }
    }
  }
  return found;
}

// Fills the table for a ring centred on x, z
export function fillCrystalTable(table, crystals, x, z) {
  table.fill(0);
  // At fixed places in the world: where a cell is full, the same crystals have to be left out every time
  const minX = (Math.floor(x / CELL) - SPAN / 2) * CELL, minZ = (Math.floor(z / CELL) - SPAN / 2) * CELL;
  table[0] = minX;
  table[1] = minZ;
  for (const c of crystals) {
    const i = Math.floor((c.x - minX) / CELL), j = Math.floor((c.z - minZ) / CELL);
    if (i < 0 || j < 0 || i >= SPAN || j >= SPAN) continue;
    for (let k = 0; k < SLOTS; k++) {
      const at = 4 + ((j * SPAN + i) * SLOTS + k) * 4;
      if (table[at + 3] > 0) continue;
      table.set([c.x, c.y + 6 * Math.sqrt(c.size), c.z, c.size], at);
      break;
    }
  }
}

// Small golden shards along the trails, each leaning towards the next one: follow them and you get to the spires
export function createTrailMarkers() {
  const geometry = new THREE.ConeGeometry(0.2, 2, 4).translate(0, 0.6, 0);
  const material = new THREE.MeshStandardNodeMaterial({ color: 0x1a1206, roughness: 0.3, flatShading: true });
  material.emissiveNode = vec3(1, 0.56, 0.12).mul(normalFlat.dot(vec3(0.5, 0.35, 0.75)).mul(0.25).add(0.5));
  const mesh = new THREE.InstancedMesh(geometry, material, CAVE_TRAILS.reduce((n, trail) => n + trail.length, 0));
  mesh.frustumCulled = false;
  const shard = new THREE.Object3D(), up = new THREE.Vector3(0, 1, 0), lean = new THREE.Vector3();
  let i = 0;
  for (const trail of CAVE_TRAILS) {
    trail.forEach(([x, y, z], k) => {
      const [ax, , az] = trail[Math.max(0, Math.min(k, trail.length - 2))], [bx, , bz] = trail[Math.min(k + 1, trail.length - 1)];
      lean.set(bx - ax, 0, bz - az).normalize().setY(0.75).normalize();
      shard.position.set(x - lean.z * 2, y, z + lean.x * 2); // Beside the way, not in it
      shard.quaternion.setFromUnitVectors(up, lean);
      shard.updateMatrix();
      mesh.setMatrixAt(i++, shard.matrix);
    });
  }
  return mesh;
}

export const nearTrail = ({ x, y, z }, within) => CAVE_TRAILS.some((trail) => trail.some((p) => Math.hypot(p[0] - x, p[1] - y, p[2] - z) < within));
