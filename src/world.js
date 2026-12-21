import * as THREE from 'three';
import { buildGeologicalFormations } from './formations.js';

export const WORLD_HALF_X = 6800;
export const WORLD_HALF_Z = 11200;
export const SPAWN_POS = new THREE.Vector3(0, 0, 10500);
export const SANCTUM_POS = new THREE.Vector3(0, 0, -9500); // Exactly 20.0 km from Spawn!
export const SANCTUM_WIN_RADIUS = 32;

// High-detail streaming local terrain around the player (3.5km x 3.5km @ 25m crisp polygons)
const LOCAL_SIZE = 3500;
const LOCAL_SEGS = 140;
const LOCAL_SNAP = 250;
let localOriginX = 0;
let localOriginZ = SPAWN_POS.z;
let localGrid = null;

// Deterministic PRNG (Mulberry32)
function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix, iz) {
  const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function noise2D(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);

  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);

  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm(x, z) {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < 4; i++) {
    value += amp * (noise2D(x * freq, z * freq) * 2 - 1);
    freq *= 2.04;
    amp *= 0.48;
  }
  return value;
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// 6 Massive Underground Loop Labyrinths buried beneath towering mountain domes!
// Each has a 3x3 looping corridor grid, 4 cardinal exits, green crystals & a central skylight shaft.
export const LABYRINTHS = [
  { cx: 120, cz: 10020, floorY: 36, rotY: 0.15 },  // First labyrinth right near the Alpine Overlook!
  { cx: -260, cz: 6850, floorY: 32, rotY: -0.25 }, // Red-Rock Canyon labyrinth
  { cx: 320, cz: 3650, floorY: 34, rotY: 0.42 },
  { cx: -180, cz: 450, floorY: 30, rotY: -0.18 },  // Shattered Highlands labyrinth
  { cx: 240, cz: -3450, floorY: 28, rotY: 0.30 },  // Ash Wastes labyrinth
  { cx: -140, cz: -7150, floorY: 24, rotY: -0.12 }, // Final labyrinth near the Northern Caldera!
];

// 16 Deep Sinkholes / Vertical Chasms carved straight into the terrain (with jump pads & green crystals inside!)
const SINKHOLES = (() => {
  const r = createRng(88421);
  const list = [
    { x: -165, z: 10180, radius: 46, depth: 68 }, // Showcase sinkhole right near the Alpine descent!
    { x: 260, z: 9380, radius: 58, depth: 82 },
  ];
  for (let i = 0; i < 14; i++) {
    const z = -8000 + (i / 13) * 17200 + (r() - 0.5) * 480;
    const x = (r() - 0.5) * 4200;
    list.push({ x, z, radius: 44 + r() * 38, depth: 60 + r() * 55 });
  }
  return list;
})();

// =========================================================
// PROCEDURALLY SEEDED 60 MULTI-DIRECTIONAL THROUGH-HILL TUNNELS
// (Random angles in all 360° — East-West shortcuts, diagonals, crisscrossing mountain bores!)
// =========================================================
const UNDERGROUND_TUNNELS = (() => {
  const r = createRng(55109);
  const list = [
    // Opening multi-directional tunnels near the Southern Overlook & Alpine descent
    { cx: 160, cz: 9820, length: 210, width: 17, height: 13, rotY: -0.55, hillR: 175, hillH: 135 },
    { cx: -210, cz: 9740, length: 195, width: 16, height: 12.5, rotY: 1.32, hillR: 165, hillH: 130 }, // E-W bore!
    // Cross-canyon E-W diagonal tunnel in the Red-Rock Canyons
    { cx: -380, cz: 6200, length: 240, width: 17, height: 13, rotY: 1.18, hillR: 190, hillH: 165 },
    // Final Crater Rim Underpass into the Obsidian Sanctum
    { cx: -65, cz: -8890, length: 220, width: 16, height: 12.5, rotY: 0.14, hillR: 160, hillH: 120 },
  ];

  // 56 additional multi-directional tunnels scattered densely in ALL directions across the 20km continent!
  for (let i = 0; i < 56; i++) {
    const z = -8400 + (i / 55) * 18200 + (r() - 0.5) * 460;
    const x = (r() - 0.5) * 4600;
    // Full 360-degree random directions (N-S, E-W, diagonals)
    const rotY = (r() - 0.5) * Math.PI * 2;
    const length = 155 + r() * 145;
    const hillR = length * 0.76 + 28;
    const hillH = 105 + r() * 125;
    list.push({
      cx: x,
      cz: z,
      length,
      width: 15.0 + r() * 4.5,
      height: 11.5 + r() * 3.5,
      rotY,
      hillR,
      hillH,
    });
  }
  return list;
})();

/**
 * 20 km Multi-Biome Vertical Terrain Height Function:
 * - Zone 1 (z > 6500): Southern Alpine Peaks — soaring 300m–550m craggy peaks & deep mountain passes
 * - Zone 2 (2000..6500): Red-Rock Canyons & Mesas — dramatic stepped flat-top buttes & 180m gorges
 * - Zone 3 (-3000..2000): Shattered Highlands — huge vertical hills, ravines & cavern mountains
 * - Zone 4 (-8200..-3000): Ash Wastes — sweeping volcanic ridges & monolith valleys
 * - Zone 5 (rSanctum < 900): Northern Crater Rim & Obsidian Sanctum Amphitheater at (0, -9500)
 */
export function getTerrainHeight(x, z) {
  const rSanctum = Math.hypot(x - SANCTUM_POS.x, z - SANCTUM_POS.z);

  // Biome blend weights along North-South expedition axis
  const alpineW = smoothstep(5500, 8200, z);
  const mesaW = smoothstep(1400, 3200, z) * (1 - smoothstep(5800, 7600, z));
  const highlandW = smoothstep(-3800, -1800, z) * (1 - smoothstep(1400, 3200, z));

  // Multi-scale vertical mountains, ridges & rolling hills (bolder verticality!)
  const giantMountains = fbm(x * 0.00048, z * 0.00048) * 265;
  const hills = fbm(x * 0.0014 + 7.2, z * 0.0014 - 4.1) * 125;
  const sharpRidges = Math.abs(fbm(x * 0.0011 - 3.3, z * 0.0011 + 8.5)) * 175;
  const detail = fbm(x * 0.0042 + 12.1, z * 0.0042 - 9.3) * 26;

  let h = 72 + giantMountains + hills + sharpRidges * 0.72 + detail;

  // Global subtle walkable multi-level stone shelves (creates distinct upper/mid/lower levels!)
  const globalStep = 46;
  const gMod = ((h % globalStep) + globalStep) % globalStep;
  const gTerraced = Math.floor(h / globalStep) * globalStep + smoothstep(0.14, 0.72, gMod / globalStep) * globalStep;
  h = h * 0.65 + gTerraced * 0.35;

  // Zone 1 (Alpine Peaks): extra vertical craggy peaks & sweeping saddles
  if (alpineW > 0.01) {
    const peakBoost = Math.pow(Math.max(0, fbm(x * 0.00085 + 2.1, z * 0.00085) + 0.35), 1.7) * 260;
    h += alpineW * peakBoost;
  }

  // Zone 2 (Red-Rock Mesas & Stepped Buttes): dramatic flat-topped vertical cliffs!
  if (mesaW > 0.01) {
    const stepH = 68;
    const rawMod = ((h % stepH) + stepH) % stepH;
    const stepped = Math.floor(h / stepH) * stepH + smoothstep(0.18, 0.52, rawMod / stepH) * stepH;
    h = h * (1 - mesaW * 0.68) + stepped * (mesaW * 0.68);
  }

  // Zone 3 (Shattered Highlands): dramatic undulating hills & deep shadow pockets
  if (highlandW > 0.01) {
    const dome = Math.sin(x * 0.0024) * Math.cos(z * 0.0022) * 75;
    h += highlandW * dome;
  }

  // Winding Grand Canyon / Sunken Gorge snaking all the way across the 20km continent!
  if (z > -8600 && z < 10100) {
    const canyonX = Math.sin(z * 0.00085) * 950 + Math.cos(z * 0.0021) * 320;
    const dCanyon = Math.abs(x - canyonX);
    const gorgeMask =
      (1 - smoothstep(85, 340, dCanyon)) *
      smoothstep(-8600, -7800, z) *
      (1 - smoothstep(9400, 10100, z));
    h = h * (1 - gorgeMask * 0.82) + 18 * (gorgeMask * 0.82);
  }

  // Secondary West & East winding expedition valleys
  if (z > -8400 && z < 9800) {
    const westX = -2100 + Math.sin(z * 0.00095 + 1.2) * 580;
    const dWest = Math.abs(x - westX);
    const wMask = (1 - smoothstep(80, 310, dWest)) * smoothstep(-8400, -7600, z) * (1 - smoothstep(9200, 9800, z));
    h = h * (1 - wMask * 0.65) + 32 * (wMask * 0.65);

    const eastX = 2100 + Math.cos(z * 0.0009 - 0.8) * 580;
    const dEast = Math.abs(x - eastX);
    const eMask = (1 - smoothstep(80, 310, dEast)) * smoothstep(-8400, -7600, z) * (1 - smoothstep(9200, 9800, z));
    h = h * (1 - eMask * 0.65) + 36 * (eMask * 0.65);
  }

  // Flatten the Northern Obsidian Sanctum Amphitheater around (0, -9500)
  const sanctumBlend = smoothstep(320, 560, rSanctum);
  h = 4.0 * (1 - sanctumBlend) + h * sanctumBlend;

  // Colossal Crater Rim Wall guarding the Northern Sanctum (rSanctum ~ 660m)
  const angleToSanctum = Math.atan2(x - SANCTUM_POS.x, z - SANCTUM_POS.z);
  const southPass = 1 - 0.88 * Math.exp(-Math.pow(angleToSanctum, 2) * 14);
  const flankPasses = 1 - 0.72 * Math.exp(-Math.pow(Math.abs(angleToSanctum) - 0.78, 2) * 12);
  const craterRing = Math.exp(-Math.pow((rSanctum - 660) / 105, 2)) * 210 * southPass * flankPasses;
  h += craterRing;

  // Soaring 340m Southern Alpine Overlook at Spawn (0, 10500)
  const dSpawn = Math.hypot(x - SPAWN_POS.x, z - SPAWN_POS.z);
  const spawnFlat = 1 - smoothstep(45, 210, dSpawn);
  h = h * (1 - spawnFlat) + 340 * spawnFlat;

  // Winding navigable ridge descent heading north from the 340m overlook into the alpine valley
  if (z > 9850 && z < 10480 && Math.abs(x) < 240) {
    const rampT = smoothstep(9850, 10480, z);
    const rampX = 1 - smoothstep(45, 210, Math.abs(x));
    const rampTarget = 62 + rampT * 278;
    h = h * (1 - rampX * 0.82) + rampTarget * (rampX * 0.82);
  }

  // Outer colossal boundary mountain walls framing the 14km x 22km continent
  const wallNoise = noise2D(x * 0.0022, z * 0.0022) * 0.55 + 0.72;
  if (Math.abs(x) > 5400) {
    const wx = smoothstep(5400, 6900, Math.abs(x));
    h += wx * wx * 750 * wallNoise;
  }
  if (z > 10680) {
    const sz = smoothstep(10680, 11500, z);
    h += sz * sz * 580 * wallNoise;
  }
  if (z < -10200) {
    const nz = smoothstep(-10200, -11400, z);
    h += nz * nz * 820 * wallNoise;
  }

  // Sculpt dramatic hills AND carve multi-directional underground tunnel floors through them!
  for (let i = 0; i < UNDERGROUND_TUNNELS.length; i++) {
    const t = UNDERGROUND_TUNNELS[i];
    const dx = x - t.cx;
    const dz = z - t.cz;
    if (Math.abs(dx) > t.hillR * 1.5 || Math.abs(dz) > t.hillR * 1.5) continue;
    const dist = Math.hypot(dx, dz);
    if (dist < t.hillR * 1.45) {
      const hillMask = 1 - smoothstep(0, t.hillR * 1.35, dist);
      h += hillMask * hillMask * t.hillH;

      const cosR = Math.cos(t.rotY);
      const sinR = Math.sin(t.rotY);
      const localX = dx * cosR - dz * sinR;
      const localZ = dx * sinR + dz * cosR;

      const halfLen = t.length * 0.5;
      const halfW = t.width * 0.5;

      if (Math.abs(localX) < halfW + 26 && Math.abs(localZ) < halfLen + 48) {
        const floorY = Math.max(22, Math.min(95, h - t.hillH * 0.65));
        const wMask = 1 - smoothstep(halfW + 3, halfW + 24, Math.abs(localX));
        const zMask = 1 - smoothstep(halfLen + 2, halfLen + 45, Math.abs(localZ));
        const carve = wMask * zMask;
        h = h * (1 - carve) + floorY * carve;
      }
    }
  }

  // Carve 16 dramatic deep Sinkholes / Giant Holes straight into the terrain!
  for (let i = 0; i < SINKHOLES.length; i++) {
    const sh = SINKHOLES[i];
    const dx = x - sh.x;
    const dz = z - sh.z;
    if (Math.abs(dx) > sh.radius * 1.4 || Math.abs(dz) > sh.radius * 1.4) continue;
    const dist = Math.hypot(dx, dz);
    if (dist < sh.radius * 1.35) {
      // Slight raised jagged rim + steep drop into a flat-ish sunken pit floor
      const rim = Math.exp(-Math.pow((dist - sh.radius * 1.05) / (sh.radius * 0.22), 2)) * 12;
      const pitMask = 1 - smoothstep(sh.radius * 0.32, sh.radius * 0.98, dist);
      h = h + rim - pitMask * sh.depth;
    }
  }

  // Carve flat subterranean floors & raise mountain domes over the 6 Underground Loop Labyrinths!
  for (let i = 0; i < LABYRINTHS.length; i++) {
    const lb = LABYRINTHS[i];
    const dx = x - lb.cx;
    const dz = z - lb.cz;
    if (Math.abs(dx) > 195 || Math.abs(dz) > 195) continue;
    const dist = Math.hypot(dx, dz);
    if (dist < 185) {
      // Raise surrounding mountain ring outside the labyrinth, carve flat subterranean floor inside!
      const ringMask = Math.exp(-Math.pow((dist - 108) / 38, 2));
      h += ringMask * 95;
      const flatMask = 1 - smoothstep(66, 102, dist);
      h = h * (1 - flatMask) + lb.floorY * flatMask;
    }
  }

  return h;
}

/**
 * Biome-aware terrain vertex color at (x, y, z)
 */
const _cCaldera = new THREE.Color(0x161922);
const _cAsh = new THREE.Color(0x282932);
const _cHighland = new THREE.Color(0x3a3b44);
const _cMesaLow = new THREE.Color(0x4b352c);
const _cMesaHigh = new THREE.Color(0x734b38);
const _cAlpineLow = new THREE.Color(0x2c3442);
const _cAlpinePeak = new THREE.Color(0x6b717e);

function computeTerrainColor(x, y, z, outColor) {
  const rSanctum = Math.hypot(x - SANCTUM_POS.x, z - SANCTUM_POS.z);
  if (rSanctum < 480) {
    outColor.copy(_cCaldera);
    return;
  }
  const hNorm = Math.max(0, Math.min(1, (y - 10) / 360));
  // Geological horizontal strata banding (like The Wave / Monument Valley layered sandstone!)
  const strata = Math.sin(y * 0.14 + noise2D(x * 0.004, z * 0.004) * 3.0) * 0.5 + 0.5;
  const bandShade = 0.84 + strata * 0.30;

  if (z > 6200) {
    // Southern Alpine Peaks
    outColor.lerpColors(_cAlpineLow, _cAlpinePeak, hNorm);
  } else if (z > 1800) {
    // Red-Rock Canyons & Mesas (strong sandstone strata!)
    outColor.lerpColors(_cMesaLow, _cMesaHigh, hNorm);
  } else if (z > -3200) {
    // Shattered Highlands
    outColor.lerpColors(_cAsh, _cHighland, hNorm);
  } else {
    // Volcanic Ash Wastes
    outColor.lerpColors(_cCaldera, _cAsh, hNorm);
  }
  outColor.multiplyScalar(bandShade);
}

/**
 * Exact height and surface normal of the rendered polygonal terrain mesh at (x, z).
 * Uses the high-detail streaming localGrid when inside it, and analytical finite-diff outside!
 */
export function getTerrainSurface(x, z) {
  if (localGrid) {
    const half = LOCAL_SIZE * 0.5;
    const relX = x - (localOriginX - half);
    const relZ = z - (localOriginZ - half);
    if (relX >= 0 && relX < LOCAL_SIZE && relZ >= 0 && relZ < LOCAL_SIZE) {
      const step = LOCAL_SIZE / LOCAL_SEGS;
      const stride = LOCAL_SEGS + 1;
      const gx = relX / step;
      const gz = relZ / step;
      const ix = Math.min(LOCAL_SEGS - 1, Math.floor(gx));
      const iz = Math.min(LOCAL_SEGS - 1, Math.floor(gz));
      const fx = gx - ix;
      const fz = gz - iz;

      const yA = localGrid[iz * stride + ix];
      const yD = localGrid[iz * stride + (ix + 1)];
      const yB = localGrid[(iz + 1) * stride + ix];
      const yC = localGrid[(iz + 1) * stride + (ix + 1)];

      let y, dydx, dydz;
      if (fx + fz <= 1) {
        dydx = (yD - yA) / step;
        dydz = (yB - yA) / step;
        y = yA + fx * (yD - yA) + fz * (yB - yA);
      } else {
        dydx = (yC - yB) / step;
        dydz = (yC - yD) / step;
        y = yC + (1 - fx) * (yB - yC) + (1 - fz) * (yD - yC);
      }
      const invLen = 1 / Math.hypot(-dydx, 1, -dydz);
      return { y, nx: -dydx * invLen, ny: invLen, nz: -dydz * invLen };
    }
  }

  // Fallback outside local high-detail patch (e.g., distant raymarching or minimap baking)
  const y = getTerrainHeight(x, z);
  const eps = 12;
  const dydx = (getTerrainHeight(x + eps, z) - y) / eps;
  const dydz = (getTerrainHeight(x, z + eps) - y) / eps;
  const invLen = 1 / Math.hypot(-dydx, 1, -dydz);
  return { y, nx: -dydx * invLen, ny: invLen, nz: -dydz * invLen };
}

/**
 * Ultra-fast analytical heightmap raymarch (zero triangle raycasting!).
 */
export function raycastTerrain(origin, dir, nearDist, farDist, outPoint) {
  const step = 28;
  let prevT = nearDist;
  let prevAbove = true;

  for (let t = nearDist; t <= farDist; t += step) {
    const px = origin.x + dir.x * t;
    const py = origin.y + dir.y * t;
    const pz = origin.z + dir.z * t;
    const ty = getTerrainSurface(px, pz).y;

    if (py <= ty) {
      if (!prevAbove) {
        if (outPoint) outPoint.set(px, ty, pz);
        return t;
      }
      let lo = prevT;
      let hi = t;
      for (let k = 0; k < 5; k++) {
        const mid = (lo + hi) * 0.5;
        const mx = origin.x + dir.x * mid;
        const my = origin.y + dir.y * mid;
        const mz = origin.z + dir.z * mid;
        if (my <= getTerrainSurface(mx, mz).y) {
          hi = mid;
        } else {
          lo = mid;
        }
      }
      if (outPoint) {
        const hx = origin.x + dir.x * hi;
        const hz = origin.z + dir.z * hi;
        outPoint.set(hx, getTerrainSurface(hx, hz).y, hz);
      }
      return hi;
    }
    prevT = t;
    prevAbove = true;
  }
  return -1;
}

function createRockGeometry(radius, detail, rng, flattenY = 0.78) {
  const geo = new THREE.IcosahedronGeometry(radius, detail);
  const pos = geo.attributes.position;
  const offsets = new Map();
  let maxHorizRadius = 0;
  let maxY = 0;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const key = `${Math.round(vx * 100)},${Math.round(vy * 100)},${Math.round(vz * 100)}`;
    let scale = offsets.get(key);
    if (scale === undefined) {
      scale = 0.84 + rng() * 0.24;
      offsets.set(key, scale);
    }
    const nx = vx * scale;
    const ny = vy * scale * flattenY;
    const nz = vz * scale;
    pos.setXYZ(i, nx, ny, nz);
    const hr = Math.hypot(nx, nz);
    if (hr > maxHorizRadius) maxHorizRadius = hr;
    if (ny > maxY) maxY = ny;
  }
  geo.computeVertexNormals();
  geo.userData.maxHorizRadius = maxHorizRadius;
  geo.userData.maxY = maxY;
  return geo;
}

export function buildWorld(scene) {
  const rng = createRng(77431);
  const solidMeshes = [];
  const colliders = [];
  const waystones = [];
  const cullableGroups = []; // Distance-culled chunks/props so 20km world runs at 60fps!
  const crystalLightAnchors = []; // Positions for pooled internal fluorescent green cave/tunnel lights
  const speedBuffs = []; // Temporary speed-up pickups scattered > 10km from the Eye
  const jumpPads = []; // High-jump launch pads for scaling cliffs, mesas & bridges!
  const mapFeatures = {
    bridges: [],
    tunnels: [],
    caves: [],
    rocks: [],
    buffs: [],
    jumpPads: [],
  };

  const stoneMat = new THREE.MeshStandardMaterial({
    color: 0x45474f,
    roughness: 0.94,
    metalness: 0.05,
    flatShading: true,
    shadowSide: THREE.DoubleSide,
  });

  const warmStoneMat = new THREE.MeshStandardMaterial({
    color: 0x5c473e,
    roughness: 0.93,
    metalness: 0.06,
    flatShading: true,
    shadowSide: THREE.DoubleSide,
  });

  const darkStoneMat = new THREE.MeshStandardMaterial({
    color: 0x2b2d36,
    roughness: 0.91,
    metalness: 0.12,
    flatShading: true,
    shadowSide: THREE.DoubleSide,
  });

  const bridgeMat = new THREE.MeshStandardMaterial({
    color: 0x3b3d46,
    roughness: 0.87,
    metalness: 0.16,
    flatShading: true,
    shadowSide: THREE.DoubleSide,
  });

  const obsidianMat = new THREE.MeshStandardMaterial({
    color: 0x161820,
    roughness: 0.5,
    metalness: 0.4,
    flatShading: true,
    shadowSide: THREE.DoubleSide,
  });

  const waystoneMat = new THREE.MeshStandardMaterial({
    color: 0x7ad8f0,
    emissive: 0x2ba8d4,
    emissiveIntensity: 1.35,
    roughness: 0.25,
    flatShading: true,
  });

  // Fluorescent green cave & tunnel crystal material
  const greenCrystalMat = new THREE.MeshStandardMaterial({
    color: 0x4dff88,
    emissive: 0x1ee85c,
    emissiveIntensity: 2.1,
    roughness: 0.18,
    metalness: 0.1,
    flatShading: true,
  });

  // Speed-up buff orb material (luminous gold-cyan kinetic surge)
  const speedBuffMat = new THREE.MeshStandardMaterial({
    color: 0xffe46b,
    emissive: 0xffb82e,
    emissiveIntensity: 2.2,
    roughness: 0.15,
    flatShading: true,
  });
  const sharedCrystalGeo = new THREE.ConeGeometry(0.95, 4.2, 5);
  const sharedBuffGeo = new THREE.OctahedronGeometry(1.5, 0);

  // Build a cluster of jagged fluorescent green crystals inside caves/tunnels
  function addGreenCrystalCluster(parentGroup, lx, ly, lz, worldX, worldY, worldZ, scale = 1.0) {
    const cluster = new THREE.Group();
    cluster.position.set(lx, ly, lz);
    for (let k = 0; k < 3; k++) {
      const shard = new THREE.Mesh(sharedCrystalGeo, greenCrystalMat);
      shard.scale.set(
        (0.75 + k * 0.22) * scale,
        (0.7 + (k % 2) * 0.45) * scale,
        (0.75 + k * 0.22) * scale
      );
      shard.position.set((k - 1) * 0.9 * scale, 1.5 * scale, (k === 1 ? 0.5 : -0.3) * scale);
      shard.rotation.set((k - 1) * 0.28, k * 1.1, (1 - k) * 0.25);
      cluster.add(shard);
    }
    parentGroup.add(cluster);
    crystalLightAnchors.push({ x: worldX, y: worldY + 2.6, z: worldZ });
  }

  function addOBBCollider(cx, cz, halfX, halfZ, minY, maxY, rotY = 0) {
    colliders.push({
      type: 'obb',
      cx,
      cz,
      halfX,
      halfZ,
      minY,
      maxY,
      cos: Math.cos(-rotY),
      sin: Math.sin(-rotY),
      cosFwd: Math.cos(rotY),
      sinFwd: Math.sin(rotY),
    });
  }

  function addCylinderCollider(cx, cz, radius, minY, maxY) {
    colliders.push({ type: 'cylinder', cx, cz, radius, minY, maxY });
  }

  function addWaystone(x, z, yOffset = 1.6) {
    const y = getTerrainHeight(x, z);
    const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.95, 0), waystoneMat);
    crystal.position.set(x, y + yOffset, z);
    scene.add(crystal);
    waystones.push({ mesh: crystal, baseY: y + yOffset, phase: rng() * Math.PI * 2 });
  }

  // =========================================================
  // 1A. DISTANT HORIZON TERRAIN (14.4 km x 23.6 km panoramic vistas!)
  // =========================================================
  const terrainMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.95,
    metalness: 0.05,
    flatShading: true,
    side: THREE.DoubleSide,
    shadowSide: THREE.DoubleSide,
  });

  {
    const macroGeo = new THREE.PlaneGeometry(14400, 23600, 120, 196);
    macroGeo.rotateX(-Math.PI / 2);
    const pos = macroGeo.attributes.position;
    const cols = new Float32Array(pos.count * 3);
    const tmpC = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const y = getTerrainHeight(x, z);
      // Offset cleanly below local high-detail valleys so coarse horizon triangles never float overhead
      pos.setY(i, y - 32);
      computeTerrainColor(x, y, z, tmpC);
      cols[i * 3] = tmpC.r;
      cols[i * 3 + 1] = tmpC.g;
      cols[i * 3 + 2] = tmpC.b;
    }
    macroGeo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    macroGeo.computeVertexNormals();

    // FrontSide only so a distant coarse triangle can NEVER render a dark underside!
    const macroMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.95,
      metalness: 0.05,
      flatShading: true,
      side: THREE.FrontSide,
    });
    const macroMesh = new THREE.Mesh(macroGeo, macroMat);
    macroMesh.receiveShadow = false;
    macroMesh.castShadow = false;
    macroMesh.matrixAutoUpdate = false;
    macroMesh.updateMatrix();
    scene.add(macroMesh);
  }

  // =========================================================
  // 1B. STREAMING HIGH-DETAIL LOCAL TERRAIN (3.6km x 3.6km @ 20m crisp polygons!)
  // =========================================================
  const localGeo = new THREE.PlaneGeometry(LOCAL_SIZE, LOCAL_SIZE, LOCAL_SEGS, LOCAL_SEGS);
  localGeo.rotateX(-Math.PI / 2);
  const localPosAttr = localGeo.attributes.position;
  const localColArr = new Float32Array(localPosAttr.count * 3);
  localGeo.setAttribute('color', new THREE.BufferAttribute(localColArr, 3));
  localGrid = new Float32Array(localPosAttr.count);

  const localTerrainMesh = new THREE.Mesh(localGeo, terrainMat);
  localTerrainMesh.receiveShadow = true;
  localTerrainMesh.castShadow = true;
  scene.add(localTerrainMesh);

  const _tmpCol = new THREE.Color();
  function rebuildLocalTerrain(centerX, centerZ) {
    localOriginX = Math.round(centerX / LOCAL_SNAP) * LOCAL_SNAP;
    localOriginZ = Math.round(centerZ / LOCAL_SNAP) * LOCAL_SNAP;
    localTerrainMesh.position.set(localOriginX, 0, localOriginZ);

    const step = LOCAL_SIZE / LOCAL_SEGS;
    const half = LOCAL_SIZE * 0.5;
    const stride = LOCAL_SEGS + 1;

    for (let iz = 0; iz <= LOCAL_SEGS; iz++) {
      const wz = localOriginZ - half + iz * step;
      for (let ix = 0; ix <= LOCAL_SEGS; ix++) {
        const wx = localOriginX - half + ix * step;
        const idx = iz * stride + ix;
        const y = getTerrainHeight(wx, wz);
        localPosAttr.setY(idx, y);
        localGrid[idx] = y;
        computeTerrainColor(wx, y, wz, _tmpCol);
        localColArr[idx * 3] = _tmpCol.r;
        localColArr[idx * 3 + 1] = _tmpCol.g;
        localColArr[idx * 3 + 2] = _tmpCol.b;
      }
    }
    localPosAttr.needsUpdate = true;
    localGeo.attributes.color.needsUpdate = true;
    localGeo.computeVertexNormals();
    localTerrainMesh.updateMatrixWorld(true);
  }

  // Initial high-detail terrain centered at Spawn Overlook
  rebuildLocalTerrain(SPAWN_POS.x, SPAWN_POS.z);

  // =========================================================
  // 2. 22 COLOSSAL ANCIENT VIADUCT BRIDGES & SKY-SPANS
  // =========================================================
  function buildBridge(cx, cz, length, width, deckElevation, rotY, pierCount) {
    mapFeatures.bridges.push({ cx, cz, length, width, deckElevation, rotY });
    const group = new THREE.Group();
    group.position.set(cx, 0, cz);
    group.rotation.y = rotY;

    const deckThickness = 15;
    const deck = new THREE.Mesh(new THREE.BoxGeometry(length, deckThickness, width), bridgeMat);
    deck.position.set(0, deckElevation, 0);
    deck.castShadow = true;
    deck.receiveShadow = true;
    group.add(deck);
    solidMeshes.push(deck);

    const parapetGeo = new THREE.BoxGeometry(length, 5.5, 3.0);
    for (const side of [-1, 1]) {
      const p = new THREE.Mesh(parapetGeo, darkStoneMat);
      p.position.set(0, deckElevation + deckThickness * 0.5 + 2.75, side * (width * 0.5 - 1.5));
      p.castShadow = true;
      p.receiveShadow = true;
      group.add(p);
      solidMeshes.push(p);
    }

    // Human-scale repeating battlement teeth along the top of the bridge (visual ruler for 700m length!)
    const toothCount = Math.min(36, Math.floor(length / 18));
    const toothGeo = new THREE.BoxGeometry(2.6, 3.8, 2.2);
    for (let t = 0; t < toothCount; t++) {
      const tx = -length * 0.48 + (t / Math.max(1, toothCount - 1)) * (length * 0.96);
      const tooth = new THREE.Mesh(toothGeo, obsidianMat);
      tooth.position.set(tx, deckElevation + deckThickness * 0.5 + 6.4, width * 0.5 - 1.5);
      group.add(tooth);
    }

    const pierW = 19;
    const pierD = width + 6;
    const spacing = length / (pierCount + 1);
    for (let i = 1; i <= pierCount; i++) {
      const lx = -length / 2 + spacing * i;
      const worldX = cx + Math.cos(rotY) * lx;
      const worldZ = cz - Math.sin(rotY) * lx;
      const groundY = getTerrainHeight(worldX, worldZ);
      const pierH = Math.max(32, deckElevation - groundY + 38);

      const pier = new THREE.Mesh(new THREE.BoxGeometry(pierW, pierH, pierD), darkStoneMat);
      pier.position.set(lx, deckElevation - deckThickness * 0.5 - pierH * 0.5 + 2, 0);
      pier.castShadow = true;
      pier.receiveShadow = true;
      group.add(pier);
      solidMeshes.push(pier);

      const plinth = new THREE.Mesh(new THREE.BoxGeometry(pierW + 7, 7, pierD + 7), obsidianMat);
      plinth.position.set(lx, groundY + 2, 0);
      plinth.castShadow = true;
      plinth.receiveShadow = true;
      group.add(plinth);
      solidMeshes.push(plinth);

      // Horizontal masonry scale bands every 24m up the colossal pier so its 130m height reads immediately!
      for (let by = groundY + 24; by < deckElevation - 16; by += 24) {
        const band = new THREE.Mesh(
          new THREE.BoxGeometry(pierW + 3.2, 2.4, pierD + 3.2),
          obsidianMat
        );
        band.position.set(lx, by, 0);
        group.add(band);
      }

      addOBBCollider(
        worldX,
        worldZ,
        (pierW + 4) * 0.5,
        (pierD + 4) * 0.5,
        groundY - 12,
        deckElevation,
        rotY
      );
    }

    const archGeo = new THREE.BoxGeometry(spacing * 0.66, 8.5, width * 0.85);
    for (let i = 0; i <= pierCount; i++) {
      const lx = -length / 2 + spacing * (i + 0.5);
      const rib = new THREE.Mesh(archGeo, obsidianMat);
      rib.position.set(lx, deckElevation - deckThickness * 0.5 - 4.2, 0);
      rib.castShadow = true;
      group.add(rib);
      solidMeshes.push(rib);
    }

    scene.add(group);
    cullableGroups.push({ obj: group, x: cx, z: cz, maxDist: 5200 });
  }

  // Hand-placed iconic bridges + procedural canyon spans across the 20km continent
  buildBridge(30, 9620, 740, 34, getTerrainHeight(30, 9620) + 125, 0.14, 5);
  buildBridge(-420, 7600, 680, 32, getTerrainHeight(-420, 7600) + 135, -0.35, 5);
  buildBridge(480, 5200, 760, 34, getTerrainHeight(480, 5200) + 140, 0.22, 5);
  buildBridge(-240, 2600, 700, 32, getTerrainHeight(-240, 2600) + 130, -0.28, 5);
  buildBridge(160, -400, 680, 32, getTerrainHeight(160, -400) + 135, 0.18, 5);
  buildBridge(-320, -3400, 720, 34, getTerrainHeight(-320, -3400) + 128, -0.22, 5);
  buildBridge(140, -6400, 660, 32, getTerrainHeight(140, -6400) + 122, 0.15, 5);
  buildBridge(-80, -8400, 620, 30, getTerrainHeight(-80, -8400) + 118, -0.10, 4);

  for (let i = 0; i < 14; i++) {
    const bz = -7800 + (i / 13) * 17000 + (rng() - 0.5) * 650;
    const bx = (rng() - 0.5) * 5200;
    const len = 420 + rng() * 340;
    const rot = (rng() - 0.5) * Math.PI;
    buildBridge(bx, bz, len, 28 + rng() * 8, getTerrainHeight(bx, bz) + 95 + rng() * 55, rot, 4);
  }

  // =========================================================
  // 3. ANCIENT RUINED GATEWAY ARCHES & LANDMARKS
  // =========================================================
  const clearZones = [];

  function buildGatewayArch(x, z, span, height, rotY) {
    clearZones.push({ x, z, r: span * 0.9 });
    const groundY = getTerrainHeight(x, z);
    const g = new THREE.Group();
    g.position.set(x, groundY, z);
    g.rotation.y = rotY;

    const colW = span * 0.28;
    const colD = span * 0.34;
    for (const side of [-1, 1]) {
      const lx = side * (span * 0.5 + colW * 0.5);
      const col = new THREE.Mesh(new THREE.BoxGeometry(colW, height + 12, colD), warmStoneMat);
      col.position.set(lx, height * 0.5 - 4, 0);
      col.castShadow = true;
      col.receiveShadow = true;
      g.add(col);
      solidMeshes.push(col);

      const wx = x + Math.cos(rotY) * lx;
      const wz = z - Math.sin(rotY) * lx;
      addOBBCollider(wx, wz, colW * 0.52, colD * 0.52, groundY - 10, groundY + height + 6, rotY);
    }

    const lintel = new THREE.Mesh(
      new THREE.BoxGeometry(span + colW * 2.4, height * 0.22, colD * 1.18),
      darkStoneMat
    );
    lintel.position.set(0, height + height * 0.1, 0);
    lintel.castShadow = true;
    lintel.receiveShadow = true;
    g.add(lintel);
    solidMeshes.push(lintel);

    scene.add(g);
    cullableGroups.push({ obj: g, x, z, maxDist: 4500 });
    addWaystone(x, z, 2.2);
  }

  // 14 iconic gateways along the 20km expedition
  const archCoords = [
    [0, 10220, 24, 38, 0.06],
    [220, 8400, 28, 48, -0.22],
    [-340, 6500, 30, 52, 0.18],
    [180, 4400, 30, 54, -0.15],
    [-260, 2100, 32, 56, 0.24],
    [140, 200, 32, 58, -0.12],
    [-190, -1900, 34, 60, 0.16],
    [210, -4200, 34, 62, -0.18],
    [-120, -6400, 36, 64, 0.10],
    [0, -8840, 42, 72, 0.0], // Grand Crater Threshold Gate!
  ];
  for (const [ax, az, sp, ah, ar] of archCoords) {
    buildGatewayArch(ax, az, sp, ah, ar);
  }

  // =========================================================
  // 4. 26 MULTI-DIRECTIONAL CARVED THROUGH-HILL TUNNELS
  // =========================================================
  function buildTunnel(cx, cz, length, innerWidth, innerHeight, rotY) {
    clearZones.push({ x: cx, z: cz, r: length * 0.62 });
    mapFeatures.tunnels.push({ cx, cz, length, width: innerWidth + 14, rotY });

    const group = new THREE.Group();
    group.position.set(cx, 0, cz);
    group.rotation.y = rotY;

    const segCount = Math.max(6, Math.round(length / 22));
    const segLen = length / segCount;
    const wallThick = 9.5;
    const roofThick = 10.0;

    for (let i = 0; i < segCount; i++) {
      const lz = -length / 2 + (i + 0.5) * segLen;
      const worldX = cx + Math.sin(rotY) * lz;
      const worldZ = cz + Math.cos(rotY) * lz;
      const groundY = getTerrainHeight(worldX, worldZ);

      const wallH = innerHeight + 20;
      for (const side of [-1, 1]) {
        const lx = side * (innerWidth * 0.5 + wallThick * 0.5);
        const wall = new THREE.Mesh(
          new THREE.BoxGeometry(wallThick, wallH, segLen + 2.4),
          darkStoneMat
        );
        wall.position.set(lx, groundY + innerHeight * 0.5 - 5, lz);
        wall.castShadow = true;
        wall.receiveShadow = true;
        group.add(wall);
        solidMeshes.push(wall);

        const wx = cx + Math.cos(rotY) * lx + Math.sin(rotY) * lz;
        const wz = cz - Math.sin(rotY) * lx + Math.cos(rotY) * lz;
        addOBBCollider(
          wx,
          wz,
          wallThick * 0.52,
          segLen * 0.54,
          groundY - 12,
          groundY + innerHeight + roofThick,
          rotY
        );
      }

      const roof = new THREE.Mesh(
        new THREE.BoxGeometry(innerWidth + wallThick * 2 + 12, roofThick, segLen + 2.8),
        stoneMat
      );
      roof.position.set(0, groundY + innerHeight + roofThick * 0.5, lz);
      roof.castShadow = true;
      roof.receiveShadow = true;
      group.add(roof);
      solidMeshes.push(roof);

      addOBBCollider(
        worldX,
        worldZ,
        (innerWidth + wallThick * 2 + 8) * 0.5,
        segLen * 0.55,
        groundY + innerHeight,
        groundY + innerHeight + roofThick + 24,
        rotY
      );

      // Craggy mountain overburden cap
      const distFromCenter = Math.abs(lz) / (length * 0.5);
      const archLift = (1 - distFromCenter * distFromCenter) * 34;
      const moundGeo = createRockGeometry(innerWidth * 1.4, 1, rng, 0.72);
      const mound = new THREE.Mesh(moundGeo, stoneMat);
      mound.position.set((rng() - 0.5) * 4, groundY + innerHeight + roofThick + 4 + archLift * 0.55, lz);
      mound.scale.set(1.5, 1.0 + archLift * 0.025, 1.15);
      mound.castShadow = true;
      mound.receiveShadow = true;
      group.add(mound);
      solidMeshes.push(mound);

      if (i % 2 === 0) {
        const rib = new THREE.Mesh(new THREE.BoxGeometry(innerWidth + 1, 1.8, 2.2), obsidianMat);
        rib.position.set(0, groundY + innerHeight - 0.8, lz);
        group.add(rib);
      }

      // Fluorescent green crystal clusters lining the underground tunnel walls!
      if (i % 3 === 1) {
        const side = i % 2 === 0 ? 1 : -1;
        const clx = side * (innerWidth * 0.44);
        const cwx = cx + Math.cos(rotY) * clx + Math.sin(rotY) * lz;
        const cwz = cz - Math.sin(rotY) * clx + Math.cos(rotY) * lz;
        addGreenCrystalCluster(group, clx, groundY + 0.2, lz, cwx, groundY + 0.8, cwz, 0.95);
      }
    }

    scene.add(group);
    cullableGroups.push({ obj: group, x: cx, z: cz, maxDist: 2600 });

    for (const endSign of [-1, 1]) {
      const mouthX = cx + Math.sin(rotY) * (endSign * (length * 0.5 + 4));
      const mouthZ = cz + Math.cos(rotY) * (endSign * (length * 0.5 + 4));
      addWaystone(mouthX, mouthZ, 1.8);
    }
  }

  for (const t of UNDERGROUND_TUNNELS) {
    buildTunnel(t.cx, t.cz, t.length, t.width, t.height, t.rotY);
  }

  // =========================================================
  // 5. 30 EXPANDED CAVE SYSTEMS WITH FLUORESCENT GREEN CRYSTALS!
  // =========================================================
  function buildCaveSystem(cx, cz, rotY, isGrandCathedral) {
    const w = isGrandCathedral ? 38 + rng() * 14 : 20 + rng() * 7;
    const h = isGrandCathedral ? 24 + rng() * 8 : 12 + rng() * 4;
    const d = isGrandCathedral ? 68 + rng() * 24 : 28 + rng() * 10;

    clearZones.push({ x: cx, z: cz, r: Math.max(w, d) * 0.95 });
    mapFeatures.caves.push({ x: cx, z: cz, r: Math.max(w, d) * 0.45, grand: isGrandCathedral });

    const groundY = getTerrainHeight(cx, cz);
    const g = new THREE.Group();
    g.position.set(cx, groundY, cz);
    g.rotation.y = rotY;

    const mat = cz > 1800 && cz < 6500 ? warmStoneMat : darkStoneMat;

    // Back wall
    const back = new THREE.Mesh(new THREE.BoxGeometry(w + 10, h + 16, 7), mat);
    back.position.set(0, h * 0.5 - 3, -d * 0.5);
    back.castShadow = true;
    back.receiveShadow = true;
    g.add(back);
    solidMeshes.push(back);

    const bx = cx + Math.sin(rotY) * (-d * 0.5);
    const bz = cz + Math.cos(rotY) * (-d * 0.5);
    addOBBCollider(bx, bz, (w + 10) * 0.5, 3.6, groundY - 12, groundY + h + 12, rotY);

    // Side walls (for Grand Cathedral caves, leave a side passage opening on +X into a branching green crystal grotto!)
    for (const side of [-1, 1]) {
      if (isGrandCathedral && side === 1) {
        // Split right wall to open into an adjoining deep crystal grotto chamber!
        const segLen = d * 0.32;
        for (const zSign of [-1, 1]) {
          const sw = new THREE.Mesh(new THREE.BoxGeometry(6.5, h + 16, segLen), mat);
          sw.position.set(w * 0.5 + 2.5, h * 0.5 - 3, zSign * (d * 0.34));
          sw.castShadow = true;
          sw.receiveShadow = true;
          g.add(sw);
          solidMeshes.push(sw);

          const sx = cx + Math.cos(rotY) * (w * 0.5 + 2.5) + Math.sin(rotY) * (zSign * d * 0.34);
          const sz = cz - Math.sin(rotY) * (w * 0.5 + 2.5) + Math.cos(rotY) * (zSign * d * 0.34);
          addOBBCollider(sx, sz, 3.4, segLen * 0.5, groundY - 12, groundY + h + 12, rotY);
        }

        // Branching side grotto chamber (26m deep x 22m wide) glowing with fluorescent green crystals!
        const gW = 28;
        const gD = 24;
        const gH = h * 0.62;
        const gOffX = w * 0.5 + gW * 0.5 + 2;

        const gRoof = new THREE.Mesh(new THREE.BoxGeometry(gW + 6, 6, gD + 8), stoneMat);
        gRoof.position.set(gOffX, gH + 2.5, 0);
        gRoof.castShadow = true;
        gRoof.receiveShadow = true;
        g.add(gRoof);
        solidMeshes.push(gRoof);

        const gBack = new THREE.Mesh(new THREE.BoxGeometry(6, gH + 14, gD + 8), mat);
        gBack.position.set(gOffX + gW * 0.5, gH * 0.5 - 2, 0);
        gBack.castShadow = true;
        g.add(gBack);
        solidMeshes.push(gBack);

        for (const gzSign of [-1, 1]) {
          const gSide = new THREE.Mesh(new THREE.BoxGeometry(gW + 4, gH + 14, 5.5), mat);
          gSide.position.set(gOffX, gH * 0.5 - 2, gzSign * (gD * 0.5 + 1.5));
          gSide.castShadow = true;
          g.add(gSide);
          solidMeshes.push(gSide);
        }

        // Giant glowing green crystal cluster inside the branching side grotto!
        const cwx = cx + Math.cos(rotY) * (gOffX + 4);
        const cwz = cz - Math.sin(rotY) * (gOffX + 4);
        addGreenCrystalCluster(g, gOffX + 4, 0, 0, cwx, groundY + 1, cwz, 1.45);
      } else {
        const sw = new THREE.Mesh(new THREE.BoxGeometry(6.5, h + 16, d), mat);
        sw.position.set(side * (w * 0.5 + 2.5), h * 0.5 - 3, 0);
        sw.castShadow = true;
        sw.receiveShadow = true;
        g.add(sw);
        solidMeshes.push(sw);

        const sx = cx + Math.cos(rotY) * (side * (w * 0.5 + 2.5));
        const sz = cz - Math.sin(rotY) * (side * (w * 0.5 + 2.5));
        addOBBCollider(sx, sz, 3.4, d * 0.5, groundY - 12, groundY + h + 12, rotY);
      }
    }

    if (isGrandCathedral) {
      // Split roof leaving a dramatic SKYLIGHT CHASM in the cavern ceiling so light pours inside!
      const roofLen = d * 0.36;
      for (const zSign of [-1, 1]) {
        const slab = new THREE.Mesh(new THREE.BoxGeometry(w + 14, 7.5, roofLen), stoneMat);
        slab.position.set(0, h + 3.5, zSign * (d * 0.32));
        slab.castShadow = true;
        slab.receiveShadow = true;
        g.add(slab);
        solidMeshes.push(slab);

        const rx = cx + Math.sin(rotY) * (zSign * d * 0.32);
        const rz = cz + Math.cos(rotY) * (zSign * d * 0.32);
        addOBBCollider(rx, rz, (w + 14) * 0.5, roofLen * 0.5, groundY + h, groundY + h + 18, rotY);
      }
      // Interior monumental stalagmite/pillar + fluorescent green crystal clusters!
      const innerPillar = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 4.2, h + 4, 6), obsidianMat);
      innerPillar.position.set(-w * 0.14, h * 0.5 - 1, -d * 0.12);
      innerPillar.castShadow = true;
      innerPillar.receiveShadow = true;
      g.add(innerPillar);
      solidMeshes.push(innerPillar);
      addCylinderCollider(
        cx + Math.cos(rotY) * innerPillar.position.x + Math.sin(rotY) * innerPillar.position.z,
        cz - Math.sin(rotY) * innerPillar.position.x + Math.cos(rotY) * innerPillar.position.z,
        4.2,
        groundY - 6,
        groundY + h + 4
      );

      // Glowing green crystal formations along the cavern interior
      const c1x = cx + Math.cos(rotY) * (-w * 0.36) + Math.sin(rotY) * (-d * 0.25);
      const c1z = cz - Math.sin(rotY) * (-w * 0.36) + Math.cos(rotY) * (-d * 0.25);
      addGreenCrystalCluster(g, -w * 0.36, 0, -d * 0.25, c1x, groundY + 1, c1z, 1.35);

      const c2x = cx + Math.sin(rotY) * (-d * 0.38);
      const c2z = cz + Math.cos(rotY) * (-d * 0.38);
      addGreenCrystalCluster(g, 0, 0, -d * 0.38, c2x, groundY + 1, c2z, 1.25);
    } else {
      const capGeo = createRockGeometry(w * 0.94, 1, rng, 0.48);
      const cap = new THREE.Mesh(capGeo, stoneMat);
      cap.position.set(0, h + 3.0, 0.8);
      cap.scale.set(1.2, 0.95, 1.28);
      cap.castShadow = true;
      cap.receiveShadow = true;
      g.add(cap);
      solidMeshes.push(cap);

      addOBBCollider(cx, cz, (w + 8) * 0.55, d * 0.62, groundY + h - 0.5, groundY + h + 18, rotY);

      // Internal fluorescent green crystal cluster illuminating the cave interior
      const c1x = cx + Math.sin(rotY) * (-d * 0.32);
      const c1z = cz + Math.cos(rotY) * (-d * 0.32);
      addGreenCrystalCluster(g, 0, 0, -d * 0.32, c1x, groundY + 1, c1z, 1.05);
    }

    scene.add(g);
    cullableGroups.push({ obj: g, x: cx, z: cz, maxDist: 2500 });
    addWaystone(cx, cz, 1.5);
  }

  // Opening sunlit cathedral cave with green crystal side-grotto right below the Southern Overlook!
  buildCaveSystem(-48, 10120, 0.45, true);
  // 29 more expanded cave systems across the 20km continent
  for (let i = 0; i < 29; i++) {
    const cz = -8600 + (i / 28) * 18400 + (rng() - 0.5) * 450;
    const cx = (rng() - 0.5) * 4800;
    const rotY = (rng() - 0.5) * Math.PI * 2;
    buildCaveSystem(cx, cz, rotY, i % 2 === 0);
  }

  // Pooled 3 dynamic fluorescent green PointLights (automatically repositioned to the 3 closest crystals!)
  // Zero GPU overhead across 20km while every cave/tunnel you enter glows vibrantly green!
  const pooledCrystalLights = [];
  for (let i = 0; i < 3; i++) {
    const pl = new THREE.PointLight(0x38ff7a, 140, 85, 1.35);
    pl.visible = false;
    scene.add(pl);
    pooledCrystalLights.push(pl);
  }

  // High-jump launch pad materials (luminous violet antigrav pad)
  const padBaseMat = new THREE.MeshStandardMaterial({
    color: 0x221d30,
    roughness: 0.65,
    metalness: 0.45,
    flatShading: true,
  });
  const padGlowMat = new THREE.MeshStandardMaterial({
    color: 0xc27dff,
    emissive: 0x9b4dff,
    emissiveIntensity: 2.3,
    roughness: 0.2,
    flatShading: true,
  });
  const sharedPadBaseGeo = new THREE.CylinderGeometry(3.4, 4.0, 0.9, 8);
  const sharedPadRingGeo = new THREE.TorusGeometry(2.3, 0.26, 6, 16);
  sharedPadRingGeo.rotateX(Math.PI / 2);

  // 38 High-Jump Launch Pads placed near cliffs, mesas, canyons & bridges across the 20km world!
  const jumpPadCoords = [
    [-22, 10410],  // First jump pad right on the Alpine Overlook!
    [45, 9880],
    [-110, 9560],
    [120, 8820],
  ];
  for (let i = 0; i < 34; i++) {
    const jz = -8400 + (i / 33) * 18200 + (rng() - 0.5) * 320;
    const jx = (rng() - 0.5) * 4600;
    jumpPadCoords.push([jx, jz]);
  }
  // Place a High-Jump Launch Pad + glowing green crystal at the bottom of EVERY Sinkhole!
  for (let i = 0; i < SINKHOLES.length; i++) {
    const sh = SINKHOLES[i];
    jumpPadCoords.push([sh.x, sh.z]);
    const floorY = getTerrainHeight(sh.x + 8, sh.z + 6);
    addGreenCrystalCluster(scene, sh.x + 8, floorY, sh.z + 6, sh.x + 8, floorY + 1, sh.z + 6, 1.35);
  }
  function addJumpPad(jx, jz, overrideY = null) {
    const jy = overrideY !== null ? overrideY : getTerrainHeight(jx, jz) + 0.35;
    const padGroup = new THREE.Group();
    padGroup.position.set(jx, jy, jz);

    const base = new THREE.Mesh(sharedPadBaseGeo, padBaseMat);
    base.receiveShadow = true;
    padGroup.add(base);

    const ring = new THREE.Mesh(sharedPadRingGeo, padGlowMat);
    ring.position.y = 0.65;
    padGroup.add(ring);

    scene.add(padGroup);
    jumpPads.push({
      group: padGroup,
      ring,
      x: jx,
      y: jy,
      z: jz,
      cooldown: 0,
      phase: rng() * Math.PI * 2,
    });
    mapFeatures.jumpPads.push({ x: jx, z: jz });
  }

  for (const [jx, jz] of jumpPadCoords) {
    addJumpPad(jx, jz);
  }
  // =========================================================
  // 5B. 34 TEMPORARY SPEED-UP BUFFS (> 10 KM FROM THE EYE: z > +500)
  // =========================================================
  const buffCoords = [
    [16, 10360], // First speed surge right along the Alpine Overlook descent!
    [-55, 9940],
    [190, 9450],
  ];
  for (let i = 0; i < 31; i++) {
    const bz = 650 + (i / 30) * 9300 + (rng() - 0.5) * 260;
    const bx = (rng() - 0.5) * 4200;
    buffCoords.push([bx, bz]);
  }
  for (const [bx, bz] of buffCoords) {
    const by = getTerrainHeight(bx, bz);
    const orb = new THREE.Mesh(sharedBuffGeo, speedBuffMat);
    orb.position.set(bx, by + 2.2, bz);
    scene.add(orb);
    speedBuffs.push({
      mesh: orb,
      x: bx,
      baseY: by + 2.2,
      z: bz,
      cooldown: 0,
      phase: rng() * Math.PI * 2,
    });
    mapFeatures.buffs.push({ x: bx, z: bz });
  }

  // =========================================================
  // 6. BOULDERS, MEGA-MONOLITHS & OPENING STEPPING STONES
  // =========================================================
  function isClearForRock(x, z, r) {
    if (Math.hypot(x - SANCTUM_POS.x, z - SANCTUM_POS.z) < 165) return false;
    if (Math.hypot(x - SPAWN_POS.x, z - SPAWN_POS.z) < 32) return false;
    if (Math.abs(x) > 5400 || z < -10000 || z > 10550) return false;
    for (const cz of clearZones) {
      if (Math.hypot(x - cz.x, z - cz.z) < cz.r + r) return false;
    }
    return true;
  }

  // Protective boulder & stepping-stone chain on the 340m Southern Alpine Overlook
  const starterCover = [
    { x: 0, z: 10474, r: 12.0, type: 'rock' },
    { x: -18, z: 10440, r: 9.0, type: 'rock' },
    { x: 22, z: 10428, r: 9.5, type: 'rock' },
    { x: 5, z: 10390, r: 8.5, type: 'monolith', h: 36, rotY: 0.22 },
    { x: -28, z: 10345, r: 9.5, type: 'rock' },
    { x: 26, z: 10315, r: 9.2, type: 'rock' },
    { x: -12, z: 10268, r: 10.0, type: 'rock' },
  ];
  for (const sc of starterCover) {
    const sy = getTerrainHeight(sc.x, sc.z);
    if (sc.type === 'monolith') {
      const w = sc.r * 1.45;
      const d = sc.r * 0.72;
      const mono = new THREE.Mesh(new THREE.BoxGeometry(w, sc.h, d), darkStoneMat);
      mono.position.set(sc.x, sy + sc.h * 0.42, sc.z);
      mono.rotation.set(0.05, sc.rotY, -0.04);
      mono.castShadow = true;
      mono.receiveShadow = true;
      scene.add(mono);
      solidMeshes.push(mono);
      addOBBCollider(sc.x, sc.z, w * 0.52 + 0.5, d * 0.52 + 0.5, sy - 8, sy + sc.h, sc.rotY);
      mapFeatures.rocks.push({ x: sc.x, z: sc.z, r: sc.r * 0.9, h: sc.h });
      cullableGroups.push({ obj: mono, x: sc.x, z: sc.z, maxDist: 3200 });
    } else {
      const geo = createRockGeometry(sc.r, 1, rng, 0.88);
      const rock = new THREE.Mesh(geo, stoneMat);
      const cy = sy + sc.r * 0.48;
      rock.position.set(sc.x, cy, sc.z);
      rock.rotation.y = rng() * Math.PI * 2;
      rock.castShadow = true;
      rock.receiveShadow = true;
      scene.add(rock);
      solidMeshes.push(rock);
      addCylinderCollider(
        sc.x,
        sc.z,
        geo.userData.maxHorizRadius + 0.25,
        sy - 8,
        cy + geo.userData.maxY + 1
      );
      mapFeatures.rocks.push({ x: sc.x, z: sc.z, r: geo.userData.maxHorizRadius, h: sc.r * 1.3 });
      cullableGroups.push({ obj: rock, x: sc.x, z: sc.z, maxDist: 3200 });
    }
  }

  // 1,450 boulders & towering mega-monoliths scattered across the 20km expedition (extra cover!)
  // Pre-build 6 shared rock geometries to save memory & GPU buffer uploads
  const sharedRockGeos = Array.from({ length: 6 }, () => createRockGeometry(1.0, 1, rng, 0.78));

  for (let i = 0; i < 1450; i++) {
    const x = (rng() - 0.5) * 6800;
    const z = -9200 + rng() * 19500;
    const isMegaMonolith = rng() < 0.24;
    const radius = isMegaMonolith ? 11 + rng() * 16 : 7 + rng() * 20;

    if (!isClearForRock(x, z, radius)) continue;

    const y = getTerrainHeight(x, z);
    const biomeMat = z > 1800 && z < 6500 ? warmStoneMat : rng() < 0.45 ? darkStoneMat : stoneMat;

    if (isMegaMonolith) {
      const h = 65 + rng() * 145;
      const w = radius * 1.45;
      const d = radius * 0.72;
      const mono = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), biomeMat);
      const rotY = rng() * Math.PI * 2;
      mono.position.set(x, y + h * 0.42, z);
      mono.rotation.set((rng() - 0.5) * 0.1, rotY, (rng() - 0.5) * 0.1);
      mono.castShadow = true;
      mono.receiveShadow = true;
      scene.add(mono);
      solidMeshes.push(mono);
      addOBBCollider(x, z, w * 0.52 + 0.5, d * 0.52 + 0.5, y - 10, y + h, rotY);
      mapFeatures.rocks.push({ x, z, r: radius * 0.9, h });
      cullableGroups.push({ obj: mono, x, z, maxDist: 2800 });
    } else {
      const geo = sharedRockGeos[i % sharedRockGeos.length];
      const rock = new THREE.Mesh(geo, biomeMat);
      const rockCenterY = y + radius * 0.4;
      rock.position.set(x, rockCenterY, z);
      rock.scale.set(radius, radius * (0.75 + rng() * 0.45), radius);
      rock.rotation.y = rng() * Math.PI * 2;
      rock.castShadow = true;
      rock.receiveShadow = true;
      scene.add(rock);
      solidMeshes.push(rock);
      addCylinderCollider(
        x,
        z,
        geo.userData.maxHorizRadius * radius + 0.25,
        y - 8,
        rockCenterY + geo.userData.maxY * radius * 1.2 + 1
      );
      mapFeatures.rocks.push({ x, z, r: geo.userData.maxHorizRadius * radius, h: radius * 1.3 });
      cullableGroups.push({ obj: rock, x, z, maxDist: 1750 });
    }
  }

  // =========================================================
  // 6B. 24 MULTI-LEVEL WALKABLE STONE OVERPASSES & CLIFF TERRACES
  // (Lets you walk ON the upper level OR duck & hide UNDERNEATH!)
  // =========================================================
  for (let i = 0; i < 24; i++) {
    const tz = -8400 + (i / 23) * 18200 + (rng() - 0.5) * 350;
    const tx = (rng() - 0.5) * 4400;
    const rotY = (rng() - 0.5) * Math.PI * 2;
    const deckW = 24 + rng() * 16;
    const deckL = 55 + rng() * 40;
    const deckH = 9.5 + rng() * 4.5;
    const groundY = getTerrainHeight(tx, tz);

    const g = new THREE.Group();
    g.position.set(tx, groundY, tz);
    g.rotation.y = rotY;

    // Upper walkable terrace deck (shelters the space underneath!)
    const deck = new THREE.Mesh(new THREE.BoxGeometry(deckW, 2.2, deckL), bridgeMat);
    deck.position.set(0, deckH, 0);
    deck.castShadow = true;
    deck.receiveShadow = true;
    g.add(deck);
    solidMeshes.push(deck);

    // 4 corner support columns
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const col = new THREE.Mesh(new THREE.BoxGeometry(3.4, deckH + 10, 3.4), darkStoneMat);
        col.position.set(sx * (deckW * 0.42), deckH * 0.5 - 5, sz * (deckL * 0.42));
        col.castShadow = true;
        col.receiveShadow = true;
        g.add(col);
        solidMeshes.push(col);
      }
    }

    // Two wide walkable access ramps leading up onto the upper deck from both ends!
    const rampRun = deckH * 2.4;
    const rampLen = Math.hypot(rampRun, deckH);
    const rampAngle = Math.atan2(deckH, rampRun);
    for (const endSign of [-1, 1]) {
      const ramp = new THREE.Mesh(new THREE.BoxGeometry(deckW * 0.55, 1.4, rampLen), stoneMat);
      ramp.position.set(0, deckH * 0.5 - 0.4, endSign * (deckL * 0.5 + rampRun * 0.5 - 0.6));
      ramp.rotation.x = endSign * rampAngle;
      ramp.castShadow = true;
      ramp.receiveShadow = true;
      g.add(ramp);
      solidMeshes.push(ramp);
    }

    scene.add(g);
    cullableGroups.push({ obj: g, x: tx, z: tz, maxDist: 2300 });
  }

  // =========================================================
  // 6C. DENSE HUMAN-SCALE VISUAL RULERS (INSTANCED — ONLY 4 DRAW CALLS!)
  // =========================================================
  // 1) 12,000 Pine / Petrified-Tree Silhouettes (4m–9m tall) densely populating the 20km corridor!
  {
    const treeCount = 12000;
    const trunkGeo = new THREE.CylinderGeometry(0.14, 0.34, 5.2, 5);
    trunkGeo.translate(0, 2.6, 0);
    const canopyGeo = new THREE.ConeGeometry(1.75, 4.6, 5);
    canopyGeo.translate(0, 5.2, 0);

    const trunkMat = new THREE.MeshStandardMaterial({
      color: 0x262328,
      roughness: 0.95,
      flatShading: true,
    });
    const canopyMat = new THREE.MeshStandardMaterial({
      color: 0x1d2b30,
      roughness: 0.95,
      flatShading: true,
    });

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
    const canopies = new THREE.InstancedMesh(canopyGeo, canopyMat, treeCount);
    trunks.receiveShadow = true;
    canopies.receiveShadow = true;

    const dummy = new THREE.Object3D();
    // 320 natural groves packed along the central 4.6km expedition corridor
    const groveCenters = [];
    for (let g = 0; g < 320; g++) {
      groveCenters.push({
        x: (rng() - 0.5) * 4600,
        z: -6600 + rng() * 17000,
      });
    }
    // Dense scenic groves around the opening Alpine overlook, canyon & first towers!
    groveCenters[0] = { x: -40, z: 10250 };
    groveCenters[1] = { x: 80, z: 9800 };
    groveCenters[2] = { x: -160, z: 9420 };
    groveCenters[3] = { x: 40, z: 9620 };
    groveCenters[4] = { x: -280, z: 9120 };
    groveCenters[5] = { x: 220, z: 9240 };

    for (let i = 0; i < treeCount; i++) {
      const grove = groveCenters[i % groveCenters.length];
      const a = rng() * Math.PI * 2;
      const r = Math.pow(rng(), 0.72) * 195;
      const tx = grove.x + Math.cos(a) * r;
      const tz = grove.z + Math.sin(a) * r;
      const ty = getTerrainHeight(tx, tz);
      const sc = 0.65 + rng() * 1.05; // 4m..10m tall human-scale trees

      dummy.position.set(tx, ty - 0.2, tz);
      dummy.rotation.set((rng() - 0.5) * 0.12, rng() * Math.PI * 2, (rng() - 0.5) * 0.12);
      dummy.scale.set(sc, sc * (0.85 + rng() * 0.5), sc);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      canopies.setMatrixAt(i, dummy.matrix);
    }
    trunks.instanceMatrix.needsUpdate = true;
    canopies.instanceMatrix.needsUpdate = true;
    trunks.frustumCulled = false;
    canopies.frustumCulled = false;
    scene.add(trunks);
    scene.add(canopies);
  }

  // 2) 2,500 Human-Scale Ruined Pillars, Broken Walls & Standing Cairns (2m–5m tall)
  // Packed along the central 4.6km expedition corridor so the world feels rich with ancient civilization!
  {
    const cairnCount = 2500;
    const cairnGeo = new THREE.BoxGeometry(1.1, 3.2, 1.1);
    cairnGeo.translate(0, 1.6, 0);
    const cairns = new THREE.InstancedMesh(cairnGeo, warmStoneMat, cairnCount);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < cairnCount; i++) {
      const cx = (rng() - 0.5) * 4600;
      const cz = -8600 + rng() * 19000;
      const cy = getTerrainHeight(cx, cz);
      const sc = 0.7 + rng() * 1.1;
      dummy.position.set(cx, cy - 0.2, cz);
      dummy.rotation.set((rng() - 0.5) * 0.28, rng() * Math.PI * 2, (rng() - 0.5) * 0.28);
      dummy.scale.set(sc * (0.7 + rng() * 1.2), sc * (0.7 + rng() * 1.2), sc);
      dummy.updateMatrix();
      cairns.setMatrixAt(i, dummy.matrix);
    }
    cairns.instanceMatrix.needsUpdate = true;
    cairns.frustumCulled = false;
    scene.add(cairns);
  }

  // 3) 4,500 Instanced Rock Outcrops & Scree Boulders (1.5m–6m) — ALL WITH SOLID COLLIDERS!
  {
    const outcropCount = 4500;
    const outcropGeo = sharedRockGeos[0];
    const outcrops = new THREE.InstancedMesh(outcropGeo, stoneMat, outcropCount);
    outcrops.receiveShadow = true;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < outcropCount; i++) {
      const ox = (rng() - 0.5) * 4800;
      const oz = -8900 + rng() * 19300;
      const oy = getTerrainHeight(ox, oz);
      const sc = 1.4 + Math.pow(rng(), 1.4) * 5.2;
      const sx = sc * (0.8 + rng() * 0.6);
      const sy = sc * (0.55 + rng() * 0.5);
      const sz = sc * (0.8 + rng() * 0.6);
      dummy.position.set(ox, oy + sc * 0.22, oz);
      dummy.rotation.set(rng() * 0.4, rng() * Math.PI * 2, rng() * 0.4);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      outcrops.setMatrixAt(i, dummy.matrix);

      // Register solid cylinder collider in the 2D spatial hash so you can NEVER walk through any outcrop!
      const colR = Math.max(sx, sz) * outcropGeo.userData.maxHorizRadius * 0.92;
      addCylinderCollider(ox, oz, colR, oy - 3, oy + sc * 0.22 + sy * outcropGeo.userData.maxY);
    }
    outcrops.instanceMatrix.needsUpdate = true;
    outcrops.frustumCulled = false;
    scene.add(outcrops);
  }

  // 3) 90 Tiny Circling Distant Bird Silhouettes (1.4m wingspan) wheeling across canyons & bridges!
  const birdCount = 90;
  const birdGeo = new THREE.ConeGeometry(0.75, 1.8, 3);
  birdGeo.rotateX(Math.PI / 2);
  birdGeo.scale(2.1, 0.18, 0.85);
  const birdMat = new THREE.MeshBasicMaterial({ color: 0x0f121a });
  const birdMesh = new THREE.InstancedMesh(birdGeo, birdMat, birdCount);
  birdMesh.frustumCulled = false;
  scene.add(birdMesh);

  const birdFlocks = [];
  for (let i = 0; i < birdCount; i++) {
    const flockIdx = i % 10;
    const fz = -7500 + (flockIdx / 9) * 17600;
    const fx = Math.sin(flockIdx * 2.3) * 1200;
    birdFlocks.push({
      cx: fx + (rng() - 0.5) * 90,
      cz: fz + (rng() - 0.5) * 90,
      y: getTerrainHeight(fx, fz) + 55 + rng() * 95,
      radius: 35 + rng() * 85,
      speed: (0.18 + rng() * 0.22) * (i % 2 === 0 ? 1 : -1),
      phase: rng() * Math.PI * 2,
    });
  }
  const _birdDummy = new THREE.Object3D();

  // =========================================================
  // 6D. ICONIC GEOLOGICAL FORMATIONS, 4-LEVEL CANYONS & UNDERGROUND LABYRINTHS!
  // =========================================================
  buildGeologicalFormations(scene, {
    getTerrainHeight,
    solidMeshes,
    cullableGroups,
    mapFeatures,
    addJumpPad,
    addGreenCrystalCluster,
    addWaystone,
    labyrinths: LABYRINTHS,
  });

  // =========================================================
  // 7. HIGH-ALTITUDE DRIFTING CLOUD STRATA
  // =========================================================
  const cloudGroup = new THREE.Group();
  const cloudMat = new THREE.MeshBasicMaterial({
    color: 0x1a1e2b,
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
  });
  for (let i = 0; i < 64; i++) {
    const w = 360 + rng() * 780;
    const d = 220 + rng() * 520;
    const h = 18 + rng() * 28;
    const cloud = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), cloudMat);
    cloud.position.set(
      (rng() - 0.5) * 11000,
      780 + rng() * 480,
      -9800 + rng() * 20400
    );
    cloud.rotation.y = rng() * Math.PI;
    cloudGroup.add(cloud);
  }
  scene.add(cloudGroup);

  // =========================================================
  // 8. THE 1.92 KM-TALL CENTRAL SPIRE & SANCTUM AT (0, -9500)
  // =========================================================
  const spireGroup = new THREE.Group();
  const baseGroundY = getTerrainHeight(SANCTUM_POS.x, SANCTUM_POS.z);
  spireGroup.position.set(SANCTUM_POS.x, 0, SANCTUM_POS.z);

  const pillarDist = 52;
  const pillarWidth = 30;
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    const px = Math.cos(a) * pillarDist;
    const pz = Math.sin(a) * pillarDist;

    const pMesh = new THREE.Mesh(new THREE.BoxGeometry(pillarWidth, 175, pillarWidth), obsidianMat);
    pMesh.position.set(px, baseGroundY + 82, pz);
    pMesh.rotation.y = a;
    pMesh.castShadow = true;
    pMesh.receiveShadow = true;
    spireGroup.add(pMesh);
    solidMeshes.push(pMesh);

    addOBBCollider(
      SANCTUM_POS.x + px,
      SANCTUM_POS.z + pz,
      pillarWidth * 0.52,
      pillarWidth * 0.52,
      baseGroundY - 10,
      baseGroundY + 175,
      a
    );
  }

  const collar = new THREE.Mesh(new THREE.CylinderGeometry(76, 96, 58, 8), obsidianMat);
  collar.position.set(0, baseGroundY + 90, 0);
  collar.castShadow = true;
  collar.receiveShadow = true;
  spireGroup.add(collar);
  solidMeshes.push(collar);

  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(44, 88, 1520, 8), obsidianMat);
  shaft.position.set(0, baseGroundY + 860, 0);
  shaft.castShadow = true;
  shaft.receiveShadow = true;
  spireGroup.add(shaft);
  solidMeshes.push(shaft);

  for (const ry of [280, 560, 840, 1120, 1400]) {
    const t = (ry - 100) / 1520;
    const rRing = 88 * (1 - t) + 44 * t + 14;
    const band = new THREE.Mesh(new THREE.CylinderGeometry(rRing, rRing + 4, 24, 8), darkStoneMat);
    band.position.set(0, baseGroundY + ry, 0);
    spireGroup.add(band);
  }

  for (const side of [-1, 1]) {
    const hornLower = new THREE.Mesh(new THREE.CylinderGeometry(30, 58, 450, 6), obsidianMat);
    hornLower.position.set(side * 112, baseGroundY + 1740, 0);
    hornLower.rotation.z = -side * 0.30;
    spireGroup.add(hornLower);

    const hornUpper = new THREE.Mesh(new THREE.CylinderGeometry(8, 30, 420, 6), obsidianMat);
    hornUpper.position.set(side * 188, baseGroundY + 2110, 0);
    hornUpper.rotation.z = side * 0.14;
    spireGroup.add(hornUpper);
  }

  const altarMat = new THREE.MeshStandardMaterial({
    color: 0x8ee4ff,
    emissive: 0x3ec6ff,
    emissiveIntensity: 2.0,
    roughness: 0.2,
    flatShading: true,
  });
  const altar = new THREE.Mesh(new THREE.OctahedronGeometry(4.8, 0), altarMat);
  altar.position.set(0, baseGroundY + 6.5, 0);
  spireGroup.add(altar);

  const sanctumLight = new THREE.PointLight(0x6ad8ff, 130, 130, 1.4);
  sanctumLight.position.set(0, baseGroundY + 12, 0);
  spireGroup.add(sanctumLight);

  const ringGeo = new THREE.RingGeometry(SANCTUM_WIN_RADIUS - 1.0, SANCTUM_WIN_RADIUS, 40);
  ringGeo.rotateX(-Math.PI / 2);
  const sanctumRing = new THREE.Mesh(
    ringGeo,
    new THREE.MeshBasicMaterial({
      color: 0x6ad8ff,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
    })
  );
  sanctumRing.position.set(0, baseGroundY + 0.2, 0);
  spireGroup.add(sanctumRing);

  scene.add(spireGroup);

  SPAWN_POS.y = getTerrainSurface(SPAWN_POS.x, SPAWN_POS.z).y;
  SANCTUM_POS.y = baseGroundY;

  // =========================================================
  // PERFORMANCE: Freeze static matrices & build 2D Spatial Hash Grids
  // =========================================================
  const CELL_SIZE = 160;
  const solidGrid = new Map();
  const colliderGrid = new Map();

  function insertIntoGrid(grid, item, minX, maxX, minZ, maxZ) {
    const cx0 = Math.floor(minX / CELL_SIZE);
    const cx1 = Math.floor(maxX / CELL_SIZE);
    const cz0 = Math.floor(minZ / CELL_SIZE);
    const cz1 = Math.floor(maxZ / CELL_SIZE);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const key = `${cx},${cz}`;
        let bucket = grid.get(key);
        if (!bucket) {
          bucket = [];
          grid.set(key, bucket);
        }
        bucket.push(item);
      }
    }
  }

  scene.updateMatrixWorld(true);
  const tmpBox = new THREE.Box3();
  for (let i = 0; i < solidMeshes.length; i++) {
    const m = solidMeshes[i];
    m.matrixAutoUpdate = false;
    m.updateMatrix();
    tmpBox.setFromObject(m);
    insertIntoGrid(solidGrid, m, tmpBox.min.x, tmpBox.max.x, tmpBox.min.z, tmpBox.max.z);
  }

  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    const r = c.type === 'cylinder' ? c.radius + 2 : Math.hypot(c.halfX, c.halfZ) + 2;
    insertIntoGrid(colliderGrid, c, c.cx - r, c.cx + r, c.cz - r, c.cz + r);
  }

  function queryGrid(grid, x, z, radius = 8) {
    const cx0 = Math.floor((x - radius) / CELL_SIZE);
    const cx1 = Math.floor((x + radius) / CELL_SIZE);
    const cz0 = Math.floor((z - radius) / CELL_SIZE);
    const cz1 = Math.floor((z + radius) / CELL_SIZE);
    if (cx0 === cx1 && cz0 === cz1) {
      return grid.get(`${cx0},${cz0}`) || [];
    }
    const result = [];
    const seen = new Set();
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const bucket = grid.get(`${cx},${cz}`);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const item = bucket[i];
          if (!seen.has(item)) {
            seen.add(item);
            result.push(item);
          }
        }
      }
    }
    return result;
  }

  let lastCullX = Infinity;
  let lastCullZ = Infinity;

  return {
    solidMeshes,
    colliders,
    mapFeatures,
    speedBuffs,
    jumpPads,
    getNearbySolidMeshes: (x, z, r) => queryGrid(solidGrid, x, z, r),
    getNearbyColliders: (x, z, r) => queryGrid(colliderGrid, x, z, r),
    /**
     * Collect all solid meshes (monoliths, boulders, bridges, tunnels, caves) in spatial-hash cells
     * intersected by the 2D line segment (x0,z0) -> (x1,z1). Ultra-fast (< 0.01ms for 1km)!
     */
    getSolidMeshesAlongSegment(x0, z0, x1, z1) {
      const dist = Math.hypot(x1 - x0, z1 - z0);
      const steps = Math.max(2, Math.ceil(dist / (CELL_SIZE * 0.65)));
      const result = [];
      const seen = new Set();
      let prevKey = '';
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const cx = Math.floor((x0 + (x1 - x0) * t) / CELL_SIZE);
        const cz = Math.floor((z0 + (z1 - z0) * t) / CELL_SIZE);
        const key = `${cx},${cz}`;
        if (key === prevKey) continue;
        prevKey = key;
        const bucket = solidGrid.get(key);
        if (!bucket) continue;
        for (let j = 0; j < bucket.length; j++) {
          const m = bucket[j];
          if (!seen.has(m)) {
            seen.add(m);
            result.push(m);
          }
        }
      }
      return result;
    },
    registerDynamicSolids(meshes) {
      const box = new THREE.Box3();
      for (let i = 0; i < meshes.length; i++) {
        const m = meshes[i];
        box.setFromObject(m);
        insertIntoGrid(solidGrid, m, box.min.x, box.max.x, box.min.z, box.max.z);
      }
    },
    altar,
    sanctumLight,
    update(dt, elapsed, playerPos) {
      altar.rotation.y = elapsed * 0.7;
      altar.position.y = baseGroundY + 6.5 + Math.sin(elapsed * 2.1) * 0.65;
      sanctumLight.intensity = 120 + Math.sin(elapsed * 3.0) * 18;
      cloudGroup.position.x = Math.sin(elapsed * 0.008) * 180;

      // Stream high-detail local terrain patch whenever player moves > 200m
      if (playerPos) {
        if (
          Math.abs(playerPos.x - localOriginX) > LOCAL_SNAP ||
          Math.abs(playerPos.z - localOriginZ) > LOCAL_SNAP
        ) {
          rebuildLocalTerrain(playerPos.x, playerPos.z);
        }

        // Distance-cull distant props every ~80m of movement to keep 60fps across 20km!
        if (Math.hypot(playerPos.x - lastCullX, playerPos.z - lastCullZ) > 80) {
          lastCullX = playerPos.x;
          lastCullZ = playerPos.z;
          for (let i = 0; i < cullableGroups.length; i++) {
            const cg = cullableGroups[i];
            const dist = Math.hypot(playerPos.x - cg.x, playerPos.z - cg.z);
            cg.obj.visible = dist < cg.maxDist;
          }
          for (let i = 0; i < waystones.length; i++) {
            const w = waystones[i];
            const dist = Math.hypot(playerPos.x - w.mesh.position.x, playerPos.z - w.mesh.position.z);
            w.mesh.visible = dist < 1400;
          }
        }
      }

      for (let i = 0; i < waystones.length; i++) {
        const w = waystones[i];
        if (!w.mesh.visible) continue;
        w.mesh.rotation.y = elapsed * 0.9 + w.phase;
        w.mesh.position.y = w.baseY + Math.sin(elapsed * 1.8 + w.phase) * 0.25;
      }

      // Animate speed-up buff orbs & check pickup proximity (only > 10km from Eye)
      if (playerPos) {
        // Assign pooled green crystal PointLights to the 3 closest crystal clusters within 220m
        const best = [
          { d: 220 * 220, a: null },
          { d: 220 * 220, a: null },
          { d: 220 * 220, a: null },
        ];
        for (let i = 0; i < crystalLightAnchors.length; i++) {
          const a = crystalLightAnchors[i];
          const dx = playerPos.x - a.x;
          const dz = playerPos.z - a.z;
          const d2 = dx * dx + dz * dz;
          if (d2 < best[2].d) {
            best[2] = { d: d2, a };
            best.sort((u, v) => u.d - v.d);
          }
        }
        for (let i = 0; i < pooledCrystalLights.length; i++) {
          const pl = pooledCrystalLights[i];
          if (best[i].a) {
            pl.visible = true;
            pl.position.set(best[i].a.x, best[i].a.y, best[i].a.z);
            pl.intensity = 135 + Math.sin(elapsed * 2.8 + i * 2.1) * 18;
          } else {
            pl.visible = false;
          }
        }

        for (let i = 0; i < speedBuffs.length; i++) {
          const b = speedBuffs[i];
          if (b.cooldown > 0) {
            b.cooldown = Math.max(0, b.cooldown - dt);
            b.mesh.visible = false;
            continue;
          }
          const dist = Math.hypot(playerPos.x - b.x, playerPos.z - b.z);
          b.mesh.visible = dist < 1600;
          if (b.mesh.visible) {
            b.mesh.rotation.y = elapsed * 2.2 + b.phase;
            b.mesh.position.y = b.baseY + Math.sin(elapsed * 3.1 + b.phase) * 0.45;
          }
        }

        // Animate & distance-cull High-Jump Launch Pads
        for (let i = 0; i < jumpPads.length; i++) {
          const jp = jumpPads[i];
          if (jp.cooldown > 0) jp.cooldown = Math.max(0, jp.cooldown - dt);
          const dist = Math.hypot(playerPos.x - jp.x, playerPos.z - jp.z);
          jp.group.visible = dist < 1800;
          if (jp.group.visible) {
            jp.ring.position.y = 0.65 + Math.sin(elapsed * 4.2 + jp.phase) * 0.35;
            jp.ring.rotation.y = elapsed * 1.4;
          }
        }
      }

      // Animate tiny circling distant bird silhouettes (adds living scale depth to canyons & bridges!)
      for (let i = 0; i < birdCount; i++) {
        const bf = birdFlocks[i];
        const ang = elapsed * bf.speed + bf.phase;
        const bx = bf.cx + Math.cos(ang) * bf.radius;
        const bz = bf.cz + Math.sin(ang) * bf.radius;
        const by = bf.y + Math.sin(elapsed * 1.6 + bf.phase) * 4.5;
        _birdDummy.position.set(bx, by, bz);
        _birdDummy.rotation.set(0, -ang + (bf.speed > 0 ? 0 : Math.PI), Math.sin(elapsed * 6 + bf.phase) * 0.25);
        _birdDummy.scale.set(1, 1, 1);
        _birdDummy.updateMatrix();
        birdMesh.setMatrixAt(i, _birdDummy.matrix);
      }
      birdMesh.instanceMatrix.needsUpdate = true;
    },
  };
}
