// Pure-JS 3D Volumetric Terrain Field & Naive Surface Nets Mesher (zero Three.js imports -> runs in Web Workers!)

export const WORLD_HALF_X = 6800;
export const SPAWN_X = -40;
export const SPAWN_Z = 7500;
export const SANCTUM_X = 0;
export const SANCTUM_Z = -7500; // 15 km from the start
export const SPAWN_LAND = 1480; // Height of the land around the start
export const SANCTUM_WIN_RADIUS = 34;

// CPU LOD0 Collision Proxy Grid (matches GPU Ring 0 5m isotropic voxels!)
export const CELLS_XZ = 22;
export const CELLS_Y = 44;
export const VOXEL_SIZE = 5.0;
export const CHUNK_WORLD_SIZE = CELLS_XZ * VOXEL_SIZE; // 110m

// Shared by CPU (terrainMath.js) and GPU (gpuTerrain.js)
export const TERRAIN_CFG = {
  SEED: 42,
  LOCAL_Y_MIN: -165.0,
  LOCAL_Y_SPAN: 615.0,
  FLOOR_CUTOFF: 12.0, // Below karstFloor - this: always rock (both CPU & GPU skip the density evaluation)
  CEIL_CUTOFF: 14.0,  // Above top + this: always air
};

const SEED = TERRAIN_CFG.SEED;

// 100% bit-exact 32-bit integer hash (identical between CPU JS and GPU WGSL f32!)
function hashU32(h) {
  h = h >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h & 0x00ffffff) / 16777216.0;
}

function hash2(ix, iz) {
  const h = (Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263)) >>> 0;
  return hashU32(h);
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

function fbm2(x, z, octaves = 3) {
  let v = 0, amp = 0.5, freq = 1;
  for (let i = 0; i < octaves; i++) {
    v += amp * (noise2D(x * freq, z * freq) * 2 - 1);
    freq *= 2.04;
    amp *= 0.48;
  }
  return v;
}

function hash3(ix, iy, iz, seed) {
  const s = Math.round(seed * 100) | 0;
  const h = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(iz | 0, 2147483647) + Math.imul(s, 1274126177)) >>> 0;
  return hashU32(h);
}

function noise3D(x, y, z, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const n000 = hash3(ix, iy, iz, seed);
  const n100 = hash3(ix + 1, iy, iz, seed);
  const n010 = hash3(ix, iy + 1, iz, seed);
  const n110 = hash3(ix + 1, iy + 1, iz, seed);
  const n001 = hash3(ix, iy, iz + 1, seed);
  const n101 = hash3(ix + 1, iy, iz + 1, seed);
  const n011 = hash3(ix, iy + 1, iz + 1, seed);
  const n111 = hash3(ix + 1, iy + 1, iz + 1, seed);

  const nx00 = n000 + (n100 - n000) * ux;
  const nx10 = n010 + (n110 - n010) * ux;
  const nx01 = n001 + (n101 - n001) * ux;
  const nx11 = n011 + (n111 - n011) * ux;

  const nxy0 = nx00 + (nx10 - nx00) * uy;
  const nxy1 = nx01 + (nx11 - nx01) * uy;
  return (nxy0 + (nxy1 - nxy0) * uz) * 2 - 1;
}

function fbm3(x, y, z, seed, octaves = 2) {
  let val = 0, amp = 0.55, freq = 1.0;
  for (let i = 0; i < octaves; i++) {
    val += amp * noise3D(x * freq, y * freq, z * freq, seed + i * 7.3);
    freq *= 2.03;
    amp *= 0.48;
  }
  return val;
}

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

// The land rises like a bowl around the Arbiter, so that it and the player see each other from further away.
// Nothing changes near it, where the final run is tuned. Metres of rise, at the start's distance.
export const BOWL = { FROM: 2000, SPAN: 13000, RISE: 700 };

export function bowlRise(x, z) {
  const t = Math.max(0, Math.hypot(x - SANCTUM_X, z - SANCTUM_Z) - BOWL.FROM) / BOWL.SPAN;
  return BOWL.RISE * t * t;
}

export function getMacroElevation(x, z) {
  const rSanctum = Math.hypot(x - SANCTUM_X, z - SANCTUM_Z);

  const continent = fbm2(x * 0.00014 + 3.1, z * 0.00014 - 1.7, 3);
  const ridges = Math.abs(fbm2(x * 0.00024 - 5.2, z * 0.00024 + 4.4, 2));
  const plates = fbm2(x * 0.00038 + 9.8, z * 0.00038 + 2.1, 2);

  let macro = 380 + continent * 340 + ridges * 240 + plates * 130 + bowlRise(x, z);

  const dSpawn = Math.hypot(x - SPAWN_X, z - SPAWN_Z);
  const spawnBlend = 1 - smoothstep(260, 1350, dSpawn);
  macro = macro * (1 - spawnBlend) + SPAWN_LAND * spawnBlend;

  const sanctumBlend = smoothstep(420, 2600, rSanctum);
  macro = 20 * (1 - sanctumBlend) + macro * sanctumBlend;

  return Math.max(10, macro);
}

// Regions along Z. Borders wander and fade instead of being straight lines. warm: canyons
// (canyonColumn), caves: caveColumn, spires: spireColumn, arches: archColumn, dunes: duneColumn,
// crater: craterColumn, shelves: shelfColumn. The weights add up to 1. Shared with gpuTerrain.js.
export const REGIONS = { WARM_MIN: 2900, WARM_MAX: 5000, CAVES_MIN: 1350, SPIRES_MIN: -500, ARCHES_MIN: -3000, DUNES_MIN: -5500, FADE: 380, WANDER: 1500, CRATER_REACH: 1700 };

export function regionTint(x, z) {
  const { WARM_MIN, WARM_MAX, CAVES_MIN, SPIRES_MIN, ARCHES_MIN, DUNES_MIN, FADE, WANDER } = REGIONS;
  const zw = z + fbm2(x * 0.0011 + 21.3, z * 0.0011 - 6.1, 3) * WANDER;
  // The crater is round, so near the Sanctum the wandering border gives way to it
  const crater = 1 - smoothstep(REGIONS.CRATER_REACH, REGIONS.CRATER_REACH + 400, Math.hypot(x - SANCTUM_X, z - SANCTUM_Z));
  const pastDunes = smoothstep(DUNES_MIN - FADE, DUNES_MIN + FADE, zw) * (1 - crater);
  return {
    shelves: smoothstep(WARM_MAX - FADE, WARM_MAX + FADE, zw),
    spires: smoothstep(SPIRES_MIN - FADE, SPIRES_MIN + FADE, zw) * (1 - smoothstep(CAVES_MIN - FADE, CAVES_MIN + FADE, zw)),
    caves: smoothstep(CAVES_MIN - FADE, CAVES_MIN + FADE, zw) * (1 - smoothstep(WARM_MIN - FADE, WARM_MIN + FADE, zw)),
    warm: smoothstep(WARM_MIN - FADE, WARM_MIN + FADE, zw) * (1 - smoothstep(WARM_MAX - FADE, WARM_MAX + FADE, zw)),
    arches: smoothstep(ARCHES_MIN - FADE, ARCHES_MIN + FADE, zw) * (1 - smoothstep(SPIRES_MIN - FADE, SPIRES_MIN + FADE, zw)),
    dunes: pastDunes * (1 - smoothstep(ARCHES_MIN - FADE, ARCHES_MIN + FADE, zw)),
    crater: 1 - pastDunes,
  };
}

// Where the hook finds no hold. Canyon rock crumbles, so canyons are climbed; the blended borders still hold, as some
// have pits. Sand gives way, the rocks standing in it do not.
export function softGround(x, y, z) {
  const { warm, dunes } = regionTint(x, z);
  if (warm > 0.55) return 'rock';
  return dunes > 0.55 && y - getMacroElevation(x, z) < duneColumn(x, z).sand + DUNES.SAND_DEPTH ? 'sand' : null;
}

// The canyon region: a plateau cut by winding canyons whose walls step back in ledges, so that every wall can be
// climbed one stamina bar at a time. One far deeper canyon (the Rift) crosses the whole route. Lengths in metres,
// heights relative to macroY. Mirrored by canyonColumn/canyonDensity in gpuTerrain.js.
export const CANYON = {
  RIM: 190, DEPTH_MIN: 34, DEPTH_VAR: 200,
  LEDGE_HEIGHT: 23,       // Must stay below CLIMB_RANGE (30) in climbing.js
  RIFT_Z: 3500, RIFT_WANDER: 900, RIFT_HALF: 30, RIFT_FLOOR: -140, RIFT_FADE_FROM: 2300, RIFT_FADE_TO: 3300,
  RIFT_BRIDGE_X: 120, RIFT_BRIDGE_HALF: 13,
};

// Approximate distance to the winding lines where the noise is zero
const canyonNoise = (x, z) => fbm2(x * 0.0021 + 41.7, z * 0.0012 - 23.9, 2);
const slotNoise = (x, z) => fbm2(x * 0.0016 + 8.8, z * 0.0027 + 71.3, 2);
const crossingNoise = (x, z) => fbm2(x * 0.0006 - 7.7, z * 0.0016 + 52.1, 2);
function lineDistance(noise, x, z) {
  const n = noise(x, z);
  const slope = Math.hypot(noise(x + 12, z) - n, noise(x, z + 12) - n) / 12;
  return Math.min(500, Math.abs(n) / Math.max(0.00025, slope));
}

function canyonColumn(x, z) {
  const base = CANYON.RIM + fbm2(x * 0.0016 - 3.1, z * 0.0016 + 9.4, 2) * 24;
  const mesaNoise = fbm2(x * 0.0042 + 5.5, z * 0.0042 - 1.9, 2);
  const mesa = smoothstep(0.12, 0.17, mesaNoise) + smoothstep(0.27, 0.32, mesaNoise);
  const depth = CANYON.DEPTH_MIN + CANYON.DEPTH_VAR * smoothstep(-0.36, 0.02, fbm2(x * 0.0011 + 17.3, z * 0.0011 + 6.2, 2));
  const width = fbm2(x * 0.0024 - 12.4, z * 0.0024 + 31.8, 2);
  const riftZ = CANYON.RIFT_Z + fbm2(x * 0.0005 + 12.2, 3.3, 2) * CANYON.RIFT_WANDER;
  const riftFade = 1 - smoothstep(CANYON.RIFT_FADE_FROM, CANYON.RIFT_FADE_TO, Math.abs(x));
  const gate = smoothstep(0.42, 0.55, noise2D(x * 0.0021 + 3.4, z * 0.0021 - 8.6));
  const slotDepth = 56 * smoothstep(0.38, 0.58, noise2D(x * 0.0019 - 5.7, z * 0.0019 + 44.1));
  return {
    base,
    slot: lineDistance(slotNoise, x, z),
    slotFloor: base - slotDepth,
    rim: base + mesa * 28,
    floor: base - depth,
    line: lineDistance(canyonNoise, x, z),
    half: 17 + width * 14,
    // Sheer walls, with stepped stretches wide enough to rest on as the ways out
    ledge: 3.5 + 6.5 * smoothstep(-0.12, 0.1, fbm2(x * 0.0055 + 61.2, z * 0.0055 - 14.7, 2)),
    bridge: lineDistance(crossingNoise, x, z) + (1 - gate) * 80,
    rift: Math.abs(z - riftZ),
    riftFloor: CANYON.RIFT_FLOOR + (base + 40 - CANYON.RIFT_FLOOR) * (1 - riftFade),
  };
}

// How far a wall has stepped back at a given height
function ledgeSetback(y) {
  const q = (y + 400) / CANYON.LEDGE_HEIGHT;
  const level = Math.floor(q);
  return level + smoothstep(0.85, 1, q - level);
}

function canyonDensity(x, y, z, c, strataPhase) {
  // Mostly upright, so that walls get buttresses and gullies instead of lumps
  const rough = noise3D(x * 0.03, y * 0.006, z * 0.03, SEED + 1201) * 9 + noise3D(x * 0.06, y * 0.05, z * 0.06, SEED + 1303) * 2.4;
  const level = ledgeSetback(y + strataPhase * 5);

  let d = (c.rim - y) * 0.07;

  const wall = c.line + rough - c.half - c.ledge * (level - ledgeSetback(c.floor + strataPhase * 5));
  const scree = c.floor + Math.max(0, c.line - c.half * 0.35) * 0.45 + rough * 0.35;
  d = Math.min(d, Math.max(wall * 0.06, (scree - y) * 0.07));

  // Slots: narrow side passages, shallow enough to climb out of anywhere
  const slotWall = c.slot + rough * 0.5 - 8 - c.ledge * 0.6 * (level - ledgeSetback(c.slotFloor + strataPhase * 5));
  d = Math.min(d, Math.max(slotWall * 0.06, (c.slotFloor + rough * 0.3 - y) * 0.07));

  const riftWall = c.rift + rough * 1.6 - CANYON.RIFT_HALF - c.ledge * (level - ledgeSetback(CANYON.RIFT_FLOOR + strataPhase * 5));
  const riftScree = c.riftFloor + Math.max(0, c.rift - 10) * 0.3 + rough * 0.6;
  d = Math.min(d, Math.max(riftWall * 0.06, (riftScree - y) * 0.07));

  // Natural bridges: a flat deck, thicker towards its ends
  const deck = Math.min(c.base + 1 - y, 11 + rough * 0.4 - c.bridge, y - (c.base - 17 - Math.max(0, c.line - 12) * 0.5));
  const riftDeck = Math.min(
    c.base + 1 - y,
    CANYON.RIFT_BRIDGE_HALF + rough * 0.5 - Math.abs(x - CANYON.RIFT_BRIDGE_X),
    y - (c.base - 30 - Math.max(0, c.rift - 20) * 0.6)
  );
  d = Math.max(d, deck * 0.07, riftDeck * 0.07);
  return Math.max(-1.8, Math.min(2.5, d));
}

// The caves: a plateau of limestone with a labyrinth inside. Two mazes of tunnels lie one above the other; where the
// upper one dips to the level of the lower they join. In each maze every cell opens towards the Arbiter or to +x, so
// one can always get through, and no part is cut off. Sinkholes let light in and the player down; towers stand in open
// courts, and one great hall lies on the route. Mirrored by caveColumn/caveDensity in gpuTerrain.js.
export const CAVES = {
  CELL: 100, WARP: 30,
  CAVERNS: 0.6, SINKS: 0.15, // Share of the cells with a cavern, and with one that is open to the sky
  CAVERN: 52,             // Radius of the largest; the smallest have about half
  FLOOR: -82, STOREY: 50, // The upper maze lies this much higher, except where it dips
  TOP: 66,
  HALF: 9, HEIGHT: 17,    // Of a tunnel
  NARROWEST: 0.72,        // Share of HALF; any less and rough walls close the tunnel
  BORDER: 0.47,           // Cave weight where a tunnel runs along the canyons and joins those that end there
  TALL_MIN: 0.16, TALL_MAX: 0.56, // Which cells of the lower maze (every other one) have a tall cavern through both storeys
  TALL: 46, GALLERY: 11,  // Its radius, and how much wider it is on the upper storey
  SPIRAL: 27,             // Radius of the ramp inside it, around a column
  SINK: 13,               // Radius of a sinkhole
  GROOVE_DEPTH: 13, GROOVE_HALF: 6, // Clefts in the plateau, the only cover up there
  PINNACLE: 25,           // Below CLIMB_RANGE
  EDGE_STEP: 21, EDGE_LEDGE: 0.036, // Metres, and share of the blend to the spires (about 15m)
  HALL_X: 150, HALL_Z: 2200, HALL_RADIUS: 88, HALL_HEIGHT: 112, HALL_OCULUS: 20, HALL_DOME: 34,
  HALL_PILLAR: 10.5, HALL_RING: 54,
  TOWERS: [[1126, 2164], [-650, 2250], [-1649, 1591]], // Open courts for t10, t11 and t12 (towers.js)
  COURT: 56, COURT_LEDGE: 9, COURT_STEP: 22, // Its walls step back, so that they can be climbed
};
export const HALL_PILLARS = [30, 90, 150, 210, 270, 330].map((degrees) => [
  CAVES.HALL_RING * Math.cos(degrees * Math.PI / 180), CAVES.HALL_RING * Math.sin(degrees * Math.PI / 180),
]);

const grooveNoise = (x, z) => fbm2(x * 0.0072 + 13.8, z * 0.0072 - 41.6, 2);

const mazeCentre = (i, j, seed) => [
  (i + 0.5 + (hash2(i + seed, j) - 0.5) * 0.44) * CAVES.CELL, (j + 0.5 + (hash2(i, j + seed) - 0.5) * 0.44) * CAVES.CELL,
];

// The mazes are straight, the land is warped
const caveWarpX = (x, z) => fbm2(x * 0.0065 + 3.3, z * 0.0065 - 8.1, 2) * CAVES.WARP * 2;
const caveWarpZ = (x, z) => fbm2(x * 0.0065 - 17.9, z * 0.0065 + 25.4, 2) * CAVES.WARP * 2;

// Where the point mx, mz of the straight mazes lies in the land
function unwarp(mx, mz) {
  let x = mx, z = mz;
  for (let k = 0; k < 8; k++) [x, z] = [mx - caveWarpX(x, z), mz - caveWarpZ(x, z)];
  return [x, z];
}

// The tall cavern in a cell of the lower maze, or null. turn: where its ramp ends and the bridge starts, 0..1
export function tallCavernAt(i, j) {
  const kind = hash2(i, j + 5101 + 311);
  if (kind < CAVES.TALL_MIN || kind > CAVES.TALL_MAX || (i + j) % 2 !== 0) return null;
  const [x, z] = unwarp(...mazeCentre(i, j, 5101));
  if (Math.hypot(x - CAVES.HALL_X, z - CAVES.HALL_Z) < 155) return null;
  for (const [tx, tz] of CAVES.TOWERS) if (Math.hypot(x - tx, z - tz) < 135) return null;
  return regionTint(x, z).caves > 0.8 ? { x, z, turn: hash2(i + 7411, j) } : null;
}

// The nearest one: distance to its middle and how far around it, 0..1 from the bridge
function tallNear(x, z, wx, wz) {
  const ci = Math.floor(wx / CAVES.CELL), cj = Math.floor(wz / CAVES.CELL);
  let dist = 500, around = 0;
  for (let j = cj - 1; j <= cj + 1; j++) {
    for (let i = ci - 1; i <= ci + 1; i++) {
      const tall = tallCavernAt(i, j);
      if (!tall) continue;
      const d = Math.hypot(x - tall.x, z - tall.z);
      if (d >= dist) continue;
      dist = d;
      const a = Math.atan2(z - tall.z, x - tall.x) / (Math.PI * 2) - tall.turn + 2;
      around = a - Math.floor(a);
    }
  }
  return { dist, around };
}

// The cavern in a cell of the lower or upper maze, or null: its centre as a function of an offset within it, and its radius
export function cavernAt(i, j, upper) {
  const seed = upper ? 5903 : 5101, shift = upper ? CAVES.CELL / 2 : 0;
  const kind = hash2(i, j + seed + 311);
  if (kind > CAVES.CAVERNS) return null;
  const [cx, cz] = mazeCentre(i, j, seed);
  const place = (dx, dz) => unwarp(cx + dx - shift, cz + dz - shift);
  return { place, radius: CAVES.CAVERN - 65 * Math.abs(kind - 0.3) };
}

// One storey of the maze: distance to the nearest tunnel, distance to the nearest room and its radius (0: none),
// distance to the nearest sinkhole. seed moves the cells' random numbers.
function maze(x, z, seed) {
  const cx = Math.floor(x / CAVES.CELL), cz = Math.floor(z / CAVES.CELL);
  const centre = (i, j) => mazeCentre(i, j, seed);
  const way = (i, j) => hash2(i + seed + 311, j); // Below 0.62 a tunnel leads to -z, above 0.38 to +x
  let line = 500, room = 500, radius = 0, sink = 500;
  const tunnel = ([ax, az], [bx, bz]) => {
    const dx = bx - ax, dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
    line = Math.min(line, Math.hypot(x - ax - dx * t, z - az - dz * t));
  };
  for (let j = cz - 1; j <= cz + 1; j++) {
    for (let i = cx - 1; i <= cx + 1; i++) {
      const at = centre(i, j);
      const out = way(i, j);
      // A cell that would be a dead end (one tunnel out, none in) opens both ways, which makes a loop
      const both = way(i, j + 1) >= 0.62 && way(i - 1, j) <= 0.38;
      if (out < 0.62 || both) tunnel(at, centre(i, j - 1));
      if (out > 0.38 || both) tunnel(at, centre(i + 1, j));
      const kind = hash2(i, j + seed + 311);
      if (kind > CAVES.CAVERNS) continue;
      const dist = Math.hypot(x - at[0], z - at[1]);
      const size = CAVES.CAVERN - 65 * Math.abs(kind - 0.3);
      if (dist - size < room - radius) { room = dist; radius = size; }
      if (kind < CAVES.SINKS) sink = Math.min(sink, dist);
    }
  }
  return { line, room, radius, sink };
}

function caveColumn(x, z, weight, warm) {
  const wx = x + caveWarpX(x, z), wz = z + caveWarpZ(x, z);
  const hall = Math.hypot(x - CAVES.HALL_X, z - CAVES.HALL_Z);
  let court = 500;
  for (const [tx, tz] of CAVES.TOWERS) court = Math.min(court, Math.hypot(x - tx, z - tz));
  const floor = CAVES.FLOOR + fbm2(x * 0.0026 + 51.3, z * 0.0026 - 12.7, 2) * 26;
  const dome = 1 - smoothstep(60, 210, hall);
  // Patches of blunt pinnacles stand on the plateau
  const forest = smoothstep(0.48, 0.62, noise2D(x * 0.0043 + 31.7, z * 0.0043 - 6.4)) * smoothstep(0.5, 0.64, noise2D(x * 0.027 - 11.2, z * 0.027 + 3.9))
    * smoothstep(80, 125, court) * (1 - dome);
  const n = grooveNoise(x, z);
  const slope = Math.hypot(grooveNoise(x + 8, z) - n, grooveNoise(x, z + 8) - n) / 8;
  const low = maze(wx, wz, 5101);
  low.sink += 40 * (1 - smoothstep(0.55, 0.7, weight));
  const high = maze(wx + CAVES.CELL / 2, wz + CAVES.CELL / 2, 5903);
  // The mazes would eat the columns and the mound of the great hall
  const nearHall = 60 * (1 - smoothstep(60, 110, hall)), inHall = 60 * (1 - smoothstep(30, 60, hall));
  low.sink += nearHall;
  for (const m of [low, high]) {
    m.room += nearHall;
    m.line += inHall;
  }
  if (warm > 0.001) {
    const border = Math.abs(weight - CAVES.BORDER) * REGIONS.FADE * 1.33; // About metres
    low.line = Math.min(low.line, border);
    high.line = Math.min(high.line, border);
  }
  return {
    floor, upper: floor + CAVES.STOREY * smoothstep(-0.22, 0.12, fbm2(x * 0.0031 - 29.4, z * 0.0031 + 7.7, 2)),
    top: CAVES.TOP + fbm2(x * 0.0038 + 8.2, z * 0.0038 + 61.9, 3) * 26 + CAVES.HALL_DOME * dome + CAVES.PINNACLE * forest,
    wide: Math.max(CAVES.NARROWEST, 0.85 + 0.5 * noise2D(x * 0.011 - 4.4, z * 0.011 + 19.2)),
    low, high, tall: tallNear(x, z, wx, wz),
    groove: Math.min(500, Math.abs(n) / Math.max(0.0008, slope)) + dome * 60,
    hall, court, bedrock: floor - 12,
  };
}

// How far inside the open space of one storey, in metres (negative in rock)
function storeyDepth(y, floor, m, wide, rough) {
  const up = y - floor;
  if (up > 60 || up < -10) return -20;
  const h = Math.max(0, up);
  const half = CAVES.HALF * wide;
  let open = (1 - Math.hypot(m.line / half, h / CAVES.HEIGHT)) * half;
  if (m.radius > 0) {
    open = Math.max(open, (1 - Math.hypot(m.room / m.radius, h / (m.radius * 0.6 + 8))) * m.radius);
    // Big rooms are held up by a column, thinnest in the middle
    if (m.radius > 26) {
      const middle = h / 12 - 1;
      open = Math.min(open, m.room - 7.5 - 4 * middle * middle);
    }
  }
  return Math.min(open + rough * 0.5, up - rough * 0.2);
}

// A tall cavern: a gallery runs around it at the height of the upper storey, and a ramp winds up around the column in the
// middle to a bridge that leads there. Where the storeys meet there is only the column.
function tallDepth(open, up, storey, dist, around, rough) {
  const h = Math.max(0, up);
  const rim = CAVES.TALL + CAVES.GALLERY * smoothstep(storey - 2, storey, h);
  open = Math.max(open, Math.min((1 - Math.hypot(dist / rim, Math.max(0, h - storey - 10) / 32)) * rim + rough * 0.4, up - rough * 0.1));
  let rock = 11 + 6 * smoothstep(storey + 14, storey + 40, h) - dist;
  if (storey > 12) {
    rock = Math.max(rock, Math.min(CAVES.SPIRAL - dist, storey * Math.min(1, around * 1.15) - h));
    const angle = around * Math.PI * 2, along = dist * Math.cos(angle), across = Math.abs(dist * Math.sin(angle));
    if (along > 0) rock = Math.max(rock, Math.min(6.5 - across, storey - h, h - storey + 9, CAVES.TALL + 6 - along));
  }
  return Math.min(open, -rock);
}

// The rock without its tunnels; caveOpen is how far inside open space the point lies. Tunnels are cut after the regions
// are mixed: mixed in, they would be blocked near the borders, and what is behind would be a trap.
let caveOpen = 0;
function caveDensity(x, y, z, c, weight, spires) {
  const rough = noise3D(x * 0.034, y * 0.03, z * 0.034, SEED + 2503) * 7 + noise3D(x * 0.08, y * 0.08, z * 0.08, SEED + 2609) * 2.4;
  let d = (c.top + rough * 0.4 - y) * 0.07;
  d = Math.min(d, Math.max((c.groove + rough * 0.4 - CAVES.GROOVE_HALF) * 0.06, (c.top - CAVES.GROOVE_DEPTH - y) * 0.07));

  let open = Math.max(storeyDepth(y, c.floor, c.low, c.wide, rough), storeyDepth(y, c.upper, c.high, c.wide, rough));
  const up = y - c.floor;
  if (c.tall.dist < CAVES.TALL + CAVES.GALLERY + 25) open = tallDepth(open, up, c.upper - c.floor, c.tall.dist, c.tall.around, rough);
  const tier = Math.floor(up / CAVES.COURT_STEP);
  // Sinkholes open up towards the plateau
  open = Math.max(open, Math.min(CAVES.SINK + Math.max(0, y - c.top + 26) * 0.45 + rough * 0.5 - c.low.sink, up));
  open = Math.max(open, Math.min(CAVES.COURT + CAVES.COURT_LEDGE * (tier + smoothstep(0.85, 1, up / CAVES.COURT_STEP - tier)) + rough * 0.5 - c.court, up - rough * 0.1));
  if (c.hall < CAVES.HALL_RADIUS + 20) {
    const h = Math.max(0, up);
    let inside = (1 - Math.hypot(c.hall / CAVES.HALL_RADIUS, h / CAVES.HALL_HEIGHT)) * CAVES.HALL_RADIUS + rough * 0.6;
    const across = h / 38 - 1;
    for (const [px, pz] of HALL_PILLARS) {
      inside = Math.min(inside, Math.hypot(x - CAVES.HALL_X - px, z - CAVES.HALL_Z - pz) - CAVES.HALL_PILLAR - 5 * Math.min(1, across * across) - rough * 0.3);
    }
    inside = Math.max(inside, CAVES.HALL_OCULUS + rough * 0.5 - c.hall);
    open = Math.max(open, Math.min(inside, up - 10 * (1 - smoothstep(8, 34, c.hall)) - rough * 0.1));
  }
  // Towards the spires the plateau comes down in steps, or its cliffs would close off corners without a way out
  if (spires > 0.001) {
    const q = Math.max(0, up) / CAVES.EDGE_STEP, level = Math.floor(q);
    d = Math.min(d, (weight - 0.45 - CAVES.EDGE_LEDGE * (level + smoothstep(0.85, 1, q - level))) * 30 + rough * 0.06);
  }
  caveOpen = open - 60 * (1 - smoothstep(0.3, 0.42, weight));
  return Math.max(-1.8, Math.min(2.5, d));
}

// The spires region: free-standing pillars on a low floor, one per grid cell, plus one giant. Shelves ring them every
// SHELF metres, widening upwards from each shelf to the next, so that a climber can rest without the pillar getting
// thinner. Mirrored by spireColumn/spireDensity in gpuTerrain.js.
export const SPIRES = {
  CELL: 100, // Close enough that the hook (60m) links most pillars to a neighbour
  FLOOR: -95, TOP_MIN: 30, TOP_VAR: 300,
  SHELF: 15, // Leaning out costs extra, so well below CLIMB_RANGE (30)
  GIANT_X: 180, GIANT_Z: 800, GIANT_RADIUS: 38, GIANT_TOP: 420,
  GIANT_SHELF: 9, // Deep enough to stand on everywhere on the 5m grid; the small pillars have 1.5 or 5.5
  GIANT_STEP: 20, GIANT_TAPER: 0.2,
  GIANT_SKIRT: 95, // How much wider it is at the foot
  GIANT_CLEAR: 250,
};

function spireColumn(x, z) {
  const giant = {
    dist: Math.hypot(x - SPIRES.GIANT_X, z - SPIRES.GIANT_Z), radius: SPIRES.GIANT_RADIUS, top: SPIRES.GIANT_TOP, shelf: SPIRES.GIANT_SHELF,
  };
  // The two pillars whose sides are nearest
  let a = giant, b = giant;
  const gap = (p) => p.dist - p.radius - (p.shelf > 6 ? SPIRES.GIANT_SKIRT : 0);
  const cx = Math.floor(x / SPIRES.CELL), cz = Math.floor(z / SPIRES.CELL);
  for (let iz = cz - 1; iz <= cz + 1; iz++) {
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      if (hash2(ix + 4001, iz) > noise2D(ix * 0.31 + 5.2, iz * 0.31 - 2.7) * 1.6) continue; // Clusters and clearings
      const px = (ix + 0.5 + (hash2(ix + 1013, iz) - 0.5) * 0.7) * SPIRES.CELL;
      const pz = (iz + 0.5 + (hash2(ix, iz + 1013) - 0.5) * 0.7) * SPIRES.CELL;
      if (Math.hypot(px - SPIRES.GIANT_X, pz - SPIRES.GIANT_Z) < SPIRES.GIANT_CLEAR) continue; // The giant stands alone
      const size = hash2(ix + 2017, iz);
      // Neighbours are of similar height, so that one can hook from top to top
      const tall = Math.max(0, Math.min(1, noise2D(ix * 0.23 - 9.1, iz * 0.23 + 4.4) * 0.9 + 0.5));
      const p = {
        dist: Math.hypot(x - px, z - pz),
        radius: 17 + 27 * size * size,
        top: SPIRES.TOP_MIN + SPIRES.TOP_VAR * (hash2(ix, iz + 2017) * 0.4 + tall * 0.6) * (0.6 + 0.4 * size),
        shelf: hash2(ix + 3019, iz) > 0.35 ? 5.5 : 1.5,
      };
      if (gap(p) < gap(a)) { b = a; a = p; } else if (gap(p) < gap(b)) b = p;
    }
  }
  const mound = smoothstep(0.12, 0.3, fbm2(x * 0.017 + 7.3, z * 0.017 - 3.9, 2)) * 11;
  const scree = Math.max(0, 34 - Math.max(0, gap(a))) * 0.55;
  const floor = SPIRES.FLOOR + fbm2(x * 0.0024 + 14.6, z * 0.0024 + 2.2, 3) * 60;
  return { a, b, bedrock: floor - 12, floor: floor + mound + scree, top: Math.max(floor + 40, gap(a) < 45 ? Math.max(a.top, b.top) : 0) };
}

function pillarDensity(y, p, rough) {
  const below = p.top - y;
  const isGiant = p.shelf > 6;
  const q = (below + rough * 0.2) / (isGiant ? SPIRES.GIANT_STEP : SPIRES.SHELF);
  const f = q - Math.floor(q);
  const lean = f < 0.84 ? 1 - f / 0.84 : (f - 0.84) / 0.16;
  const taper = isGiant ? SPIRES.GIANT_TAPER : p.shelf < 2 ? 0.1 : 0.07;
  return Math.min((p.radius * (1 - 0.35 * Math.exp(-Math.max(0, below) / 14)) + below * taper + p.shelf * lean + rough - p.dist) * 0.06, below * 0.07);
}

function spireDensity(x, y, z, c) {
  const rough = noise3D(x * 0.024, y * 0.008, z * 0.024, SEED + 1409) * 14 + noise3D(x * 0.07, y * 0.06, z * 0.07, SEED + 1511) * 2;
  const d = Math.max((c.floor + rough * 0.25 - y) * 0.07, pillarDensity(y, c.a, rough), pillarDensity(y, c.b, rough));
  return Math.max(-1.8, Math.min(2.5, d));
}

// The arches region: long parallel fins of rock across the route, pierced by arched openings, with vaulted halls
// between some of them. One giant arch stands in a clearing. Mirrored by archColumn/archDensity in gpuTerrain.js.
export const ARCHES = {
  PITCH: 118,     // Between fins
  OPENING: 150,   // Between openings along a fin
  FLOOR: -95, SHELF: 20,
  ROOF: 92,       // Underside of the halls, above the floor
  GIANT_X: 180, GIANT_Z: -1750, GIANT_HALF: 135, GIANT_HEIGHT: 225, GIANT_CLEAR: 210,
  TOWERS: [[-420, -1200], [1140, -1450], [-940, -2327], [-180, -2653]], // Open ground for t17, t18, t20 and t21 (towers.js)
  TOWER_CLEAR: 35,
};

function archColumn(x, z) {
  // Along (v) and across (u) the fins, which run at a slant and wind a little
  const u = x * 0.34 + z * 0.94 + fbm2(x * 0.0017 + 3.9, z * 0.0017 + 27.1, 2) * 130;
  const v = x * 0.94 - z * 0.34;
  const fin = Math.floor(u / ARCHES.PITCH);
  const dist = Math.abs(u / ARCHES.PITCH - fin - 0.5) * ARCHES.PITCH;
  const gx = x - ARCHES.GIANT_X, gz = z - ARCHES.GIANT_Z;
  const fromGiant = Math.hypot(gx, gz);
  let clear = smoothstep(ARCHES.GIANT_CLEAR, ARCHES.GIANT_CLEAR + 90, fromGiant); // 0 where there are no fins
  for (const [tx, tz] of ARCHES.TOWERS) {
    clear = Math.min(clear, smoothstep(ARCHES.TOWER_CLEAR, ARCHES.TOWER_CLEAR + 50, Math.hypot(x - tx, z - tz)));
  }

  const floor = ARCHES.FLOOR + fbm2(x * 0.0022 - 8.4, z * 0.0022 + 33.7, 3) * 50;
  const mound = smoothstep(0.1, 0.3, fbm2(x * 0.016 - 4.1, z * 0.016 + 12.6, 2)) * 12 * clear;

  const tall = noise2D(v * 0.0042 + fin * 7.31, fin * 3.17 + 0.5);
  let top = floor + 45 + 210 * smoothstep(-0.5, 0.75, tall);
  const half = 15 + noise2D(v * 0.011 + 40.7, fin * 5.3 + 0.5) * 6 - (1 - clear) * 90;

  // Halls: a roof from fin to fin, with gaps that let light in
  const hall = Math.min(
    noise2D(x * 0.0031 + 61.3, z * 0.0031 - 17.9) + 0.02,
    0.42 - noise2D(x * 0.013 - 22.4, z * 0.013 + 9.6)
  ) * 90 - (1 - clear) * 200;
  const roof = floor + ARCHES.ROOF + noise2D(x * 0.002 + 5.5, z * 0.002 + 81.2) * 18;
  if (hall > -30) top = Math.max(top, roof + 58 * smoothstep(-30, 5, hall));

  const cell = Math.floor(v / ARCHES.OPENING);
  const size = hash2(cell + 5003, fin);
  const wide = 24 + 26 * size;
  const center = (cell + 0.5 + (hash2(cell, fin + 5003) - 0.5) * 0.3) * ARCHES.OPENING;
  const raised = hash2(cell + 6007, fin) > 0.75 ? 34 : 0; // Some are windows above the ground
  const height = Math.min(40 + 62 * size, top - 24 - floor - raised);
  return {
    floor: floor + mound, bedrock: floor - 12,
    dist, half, top, hall, roof,
    across: (v - center) / wide, wide, sill: floor + raised - 4, height,
    gx, gz, base: floor,
    highest: Math.max(top, fromGiant < ARCHES.GIANT_CLEAR ? floor + ARCHES.GIANT_HEIGHT + 45 : 0),
  };
}

function archDensity(x, y, z, c) {
  const rough = noise3D(x * 0.026, y * 0.009, z * 0.026, SEED + 1601) * 11 + noise3D(x * 0.07, y * 0.06, z * 0.07, SEED + 1709) * 2;
  const below = c.top - y;
  const q = (below + rough * 0.3) / ARCHES.SHELF;
  const f = q - Math.floor(q);
  const lean = f < 0.84 ? 1 - f / 0.84 : (f - 0.84) / 0.16;
  let fin = Math.min(c.half + lean * 5 + Math.max(0, below) * 0.03 + rough * 0.7 - c.dist, below);
  if (c.height > 12) {
    const inside = 1 - Math.hypot(c.across, Math.max(0, y - c.sill) / c.height);
    fin = Math.min(fin, y < c.sill ? 99 : -inside * Math.min(c.wide, c.height) + rough * 0.3);
  }
  // Vaulted: highest halfway between two fins
  const vault = c.roof + 24 * smoothstep(12, 52, c.dist) + rough * 0.4;
  const roof = Math.min(c.roof + 56 + rough * 0.3 - y, y - vault, c.hall + rough);
  let d = Math.max((c.floor + rough * 0.25 - y) * 0.07, fin * 0.06, roof * 0.06);

  // The giant: a tapering band of rock along half an ellipse
  if (Math.abs(c.gz) < 60 && Math.abs(c.gx) < ARCHES.GIANT_HALF + 80) {
    const ring = Math.hypot(c.gx / ARCHES.GIANT_HALF, (y - c.base) / ARCHES.GIANT_HEIGHT);
    const high = Math.max(0, Math.min(1, (y - c.base) / ARCHES.GIANT_HEIGHT));
    const off = Math.abs(ring - 1) * (ARCHES.GIANT_HALF + (ARCHES.GIANT_HEIGHT - ARCHES.GIANT_HALF) * high);
    d = Math.max(d, Math.min(34 - 14 * high + rough * 0.6 - off, 27 - 8 * high + rough * 0.5 + lean * 3 - Math.abs(c.gz)) * 0.06);
  }
  return Math.max(-1.8, Math.min(2.5, d));
}

// The dunes: long ridges across the route, whose steep sides face away from the Arbiter and hide the player. A few
// rocks stand in the sand, and one great ring of rock lies half buried. Mirrored in gpuTerrain.js.
export const DUNES = {
  LENGTH: 175, HEIGHT: 36,
  CREST: 0.66,     // Share of the length that rises gently, on the Arbiter's side
  LEVEL: -70,
  ROCK_CELL: 360,
  SAND_DEPTH: 3,   // Ground up to this far above the sand surface counts as sand
  RING_X: 180, RING_Z: -4150, RING_RADIUS: 150, RING_HALF: 24, RING_LEAN: 0.35,
  RING_CENTER: 45, // Above LEVEL
  TOWERS: [[780, -3650], [240, -4600]], // Level sand for t22 and t24 (towers.js)
};

function duneSand(x, z) {
  const u = z * 0.97 + x * 0.24 + fbm2(x * 0.0021 - 14.2, z * 0.0021 + 6.6, 2) * 150;
  const q = u / DUNES.LENGTH;
  const t = q - Math.floor(q);
  const rise = t / DUNES.CREST, fall = (1 - t) / (1 - DUNES.CREST);
  const ridge = t < DUNES.CREST ? rise * rise * (1.6 - 0.6 * rise) : fall * (0.6 + 0.4 * fall);
  let height = DUNES.HEIGHT * (0.3 + 0.7 * smoothstep(-0.45, 0.35, noise2D(x * 0.0034 + 71.5, z * 0.0034 - 3.8)));
  for (const [tx, tz] of DUNES.TOWERS) height *= smoothstep(20, 110, Math.hypot(x - tx, z - tz));
  height *= smoothstep(110, 330, Math.hypot(x - DUNES.RING_X, z - DUNES.RING_Z)); // Low sand, so the ring stands out
  return DUNES.LEVEL + fbm2(x * 0.0015 + 19.4, z * 0.0015 - 44.3, 2) * 45 + ridge * height;
}

function duneColumn(x, z) {
  const cx = Math.floor(x / DUNES.ROCK_CELL), cz = Math.floor(z / DUNES.ROCK_CELL);
  const size = hash2(cx + 7019, cz);
  const px = (cx + 0.5 + (hash2(cx + 7103, cz) - 0.5) * 0.4) * DUNES.ROCK_CELL;
  const pz = (cz + 0.5 + (hash2(cx, cz + 7103) - 0.5) * 0.4) * DUNES.ROCK_CELL;
  let near = Math.hypot(px - DUNES.RING_X, pz - DUNES.RING_Z) - 200;
  for (const [tx, tz] of DUNES.TOWERS) near = Math.min(near, Math.hypot(px - tx, pz - tz));
  const present = hash2(cx, cz + 7019) < 0.5 && near > 130;
  const rock = {
    dist: present ? Math.hypot(x - px, z - pz) : 9999,
    radius: 16 + 34 * size,
    top: DUNES.LEVEL + 45 + 60 * hash2(cx + 7207, cz),
    shelf: 5.5,
  };
  const drift = Math.max(0, 40 - Math.max(0, rock.dist - rock.radius - 8)) * 0.3; // Sand piled against the rock
  const sand = duneSand(x, z) + drift;
  const ringNear = Math.hypot(x - DUNES.RING_X, z - DUNES.RING_Z) < DUNES.RING_RADIUS + 60;
  return {
    sand, rock, ringNear, bedrock: sand - 14,
    top: Math.max(sand, rock.dist < rock.radius + 40 ? rock.top : 0, ringNear ? DUNES.LEVEL + DUNES.RING_RADIUS + 110 : 0),
  };
}

function duneDensity(x, y, z, c) {
  let d = (c.sand - y) * 0.07;
  if (c.rock.dist > 100 && !c.ringNear) return Math.max(-1.8, Math.min(2.5, d));
  const rough = noise3D(x * 0.024, y * 0.011, z * 0.024, SEED + 1801) * 12 + noise3D(x * 0.07, y * 0.06, z * 0.07, SEED + 1907) * 2;
  d = Math.max(d, pillarDensity(y, c.rock, rough));
  if (c.ringNear) {
    // Leaning back a little, its centre just above the sand
    const rx = x - DUNES.RING_X, ry = y - DUNES.LEVEL - DUNES.RING_CENTER, rz = z - DUNES.RING_Z;
    const up = ry * Math.cos(DUNES.RING_LEAN) - rz * Math.sin(DUNES.RING_LEAN);
    const off = ry * Math.sin(DUNES.RING_LEAN) + rz * Math.cos(DUNES.RING_LEAN);
    d = Math.max(d, (DUNES.RING_HALF + rough * 0.5 - Math.hypot(Math.hypot(rx, up) - DUNES.RING_RADIUS, off * 0.8)) * 0.06);
  }
  return Math.max(-1.8, Math.min(2.5, d));
}

// The crater: a broken rim wall around the Sanctum, terraces stepping down inside it, then a flat floor. The Arbiter
// looks down steeply here, so cover is what stands overhead: table rocks, and the walls of deep winding cracks.
// Mirrored in gpuTerrain.js.
export const CRATER = {
  RIM: 1450, RIM_HALF: 40, RIM_HEIGHT: 150, RIM_VAR: 70,
  // Ways through the rim: direction from the Sanctum (0 = towards the start) and half the width in metres
  GAPS: [[21, 45], [-29, 70], [68, 60], [-80, 45], [118, 80], [-131, 60], [172, 50]]
    .map(([degrees, half]) => [Math.sin(degrees * Math.PI / 180), Math.cos(degrees * Math.PI / 180), half]),
  BOWL: 110,       // How much deeper than the land around it
  TERRACE: 22,     // Below CLIMB_RANGE, so there is always a way back up
  CRACK_DEPTH: 24, CRACK_HALF: 8,
  TABLE_CELL: 130,
  COVERS: [[-33, -7187], [185, -7245], [313, -7539]], // Extra table rocks 315m from the Sanctum: the last cover. Hooking from here wins about 1 in 4, from 300m half, from 330m almost never
  COVER_CAP: 27, COVER_TALL: 36,
  TOWERS: [[620, -5830], [-430, -6560]], // Free of tables and cracks for t26 and t27 (towers.js)
};

const crackNoise = (x, z) => fbm2(x * 0.0034 + 27.4, z * 0.0034 + 88.2, 2);

// Distance from the Sanctum, distance outside the rim, and the ground relative to macroY
function craterGround(x, z, macroY) {
  const r = Math.max(1, Math.hypot(x - SANCTUM_X, z - SANCTUM_Z));
  const a = (x - SANCTUM_X) / r, b = (z - SANCTUM_Z) / r;
  const out = r - CRATER.RIM - noise2D(a * 2.1 + 3.3, b * 2.1 - 7.7) * 130;
  const plain = 8 + CRATER.BOWL * smoothstep(240, 1300, r) - (CRATER.BOWL + 55) * smoothstep(0, 420, out)
    + fbm2(x * 0.004 + 33.1, z * 0.004 - 12.8, 2) * 22 * smoothstep(260, 520, r);
  const q = (macroY + plain) / CRATER.TERRACE;
  const level = Math.floor(q);
  const step = (level + smoothstep(0.86, 1, q - level)) * CRATER.TERRACE - macroY;
  const terraced = smoothstep(250, 360, r) * (1 - smoothstep(-20, 120, out));
  return { r, a, b, out, ground: plain + (step - plain) * terraced };
}

function craterColumn(x, z, macroY) {
  const { r, a, b, out, ground } = craterGround(x, z, macroY);
  let clear = 1;
  for (const [tx, tz] of CRATER.TOWERS) clear = Math.min(clear, smoothstep(30, 70, Math.hypot(x - tx, z - tz)));

  let gap = 0;
  for (const [ga, gb, half] of CRATER.GAPS) gap = Math.max(gap, 1 - smoothstep(half, half + 60, Math.hypot(a - ga, b - gb) * CRATER.RIM));
  const rim = {
    dist: Math.abs(out),
    radius: CRATER.RIM_HALF + noise2D(a * 14 - 6.1, b * 14 + 9.9) * 9 - gap * 110,
    top: CRATER.BOWL + CRATER.RIM_HEIGHT + CRATER.RIM_VAR * noise2D(a * 9 + 41.2, b * 9 - 5.3),
    shelf: 5.5,
  };

  const depth = CRATER.CRACK_DEPTH * smoothstep(300, 420, r) * (1 - smoothstep(-190, -110, out)) * clear;
  const crack = depth > 0.5 ? lineDistance(crackNoise, x, z) : 500;

  // Table rocks, one per grid cell at most
  const cx = Math.floor(x / CRATER.TABLE_CELL), cz = Math.floor(z / CRATER.TABLE_CELL);
  const px = (cx + 0.5 + (hash2(cx + 8101, cz) - 0.5) * 0.3) * CRATER.TABLE_CELL;
  const pz = (cz + 0.5 + (hash2(cx, cz + 8101) - 0.5) * 0.3) * CRATER.TABLE_CELL;
  const size = hash2(cx + 8209, cz);
  let table = 9999, tableGround = 0;
  if (hash2(cx, cz + 8209) < 0.7 && Math.hypot(x - px, z - pz) < 60) {
    const tableMacro = getMacroElevation(px, pz);
    const at = craterGround(px, pz, tableMacro);
    let free = Math.abs(at.out) > 85 && at.r > 330;
    for (const [tx, tz] of CRATER.TOWERS) free &&= Math.hypot(px - tx, pz - tz) > 75;
    if (free) {
      table = Math.hypot(x - px, z - pz);
      tableGround = at.ground + tableMacro - macroY;
    }
  }
  let cap = 19 + 17 * size, tall = 26 + 24 * hash2(cx, cz + 8311);
  for (const [tx, tz] of CRATER.COVERS) {
    const dist = Math.hypot(x - tx, z - tz);
    if (dist >= 60 || dist >= table) continue;
    const coverMacro = getMacroElevation(tx, tz);
    table = dist;
    tableGround = craterGround(tx, tz, coverMacro).ground + coverMacro - macroY;
    cap = CRATER.COVER_CAP;
    tall = CRATER.COVER_TALL;
  }
  return {
    ground, depth, crack, rim, table, tableGround, cap, tall,
    bedrock: ground - depth - 12,
    top: Math.max(ground, rim.dist < 70 ? rim.top : 0, table < 60 ? tableGround + 60 : 0),
  };
}

function craterDensity(x, y, z, c) {
  const rough = noise3D(x * 0.025, y * 0.012, z * 0.025, SEED + 2003) * 11 + noise3D(x * 0.07, y * 0.06, z * 0.07, SEED + 2111) * 2;
  let d = (c.ground + rough * 0.12 - y) * 0.07;
  d = Math.min(d, Math.max((c.crack + rough * 0.4 - CRATER.CRACK_HALF) * 0.06, (c.ground - c.depth + rough * 0.12 - y) * 0.07));
  if (c.rim.dist < 80) d = Math.max(d, pillarDensity(y, c.rim, rough));
  if (c.table < 60) {
    const up = y - c.tableGround;
    const stem = Math.min(11 + rough * 0.25 + Math.max(0, 8 - up) * 0.5 - c.table, c.tall - 8 - up);
    const cap = Math.min(c.cap + rough * 0.6 - c.table, c.tall + rough * 0.2 - up, up - c.tall + 25 - c.table * 0.24);
    d = Math.max(d, stem * 0.06, cap * 0.07);
  }
  return Math.max(-1.8, Math.min(2.5, d));
}

// The shelves, where the game starts: level steps of rock with short walls, undercut in places and sloping down in
// others, so there is always a dry corner to hide in and an easy way on. Stacks of loose slabs stand on them, and one
// great slab leans over the first valley. Mirrored in gpuTerrain.js.
export const SHELVES = {
  LEVEL: 150, HILLS: 150,
  START_RISE: 40,    // The start lies on a rise, looking out over the valley
  STEP: 20,          // Below CLIMB_RANGE (30), so that one stamina bar is always enough
  FLAT_OFFSET: 2.5,  // Keeps flat ground halfway between two voxels, where CPU and GPU cannot round differently
  UNDERCUT: 12, RAMP: 34,
  VALLEY_Z: 7080, VALLEY_DEPTH: 60,
  STACK_CELL: 230, STACK_LAYER: 15,
  SLAB_X: -150, SLAB_Z: 7075, SLAB_Y: 184, SLAB_LEAN: 0.42, SLAB_LONG: 195, SLAB_WIDE: 46, SLAB_THICK: 15,
  SLAB_PROP_X: -255,
  TERRACE_X: 150, TERRACE_Z: 6830, TERRACE_HEIGHT: 1432.5, // Levelled ground for t0
  TOWERS: [[150, 6830], [-486, 6097], [610, 5971]], // Free of stacks for t0, t1 and t2 (towers.js)
};

// Above sea level, not relative to macroY, so that the steps are level where the land falls away
function shelfHeight(x, z) {
  const open = smoothstep(40, 240, Math.hypot(x - SPAWN_X, z - SPAWN_Z)); // Level around the start
  const hills = fbm2(x * 0.0016 + 11.9, z * 0.0016 - 27.3, 3) * SHELVES.HILLS + fbm2(x * 0.0058 - 3.7, z * 0.0058 + 18.2, 2) * 18;
  const valleyZ = SHELVES.VALLEY_Z + fbm2(x * 0.0013 + 5.1, 9.7, 2) * 160;
  const height = getMacroElevation(x, z) + SHELVES.LEVEL + hills * open + SHELVES.START_RISE * (1 - open) - SHELVES.VALLEY_DEPTH * (1 - smoothstep(20, 170, Math.abs(z - valleyZ)));
  const terrace = 1 - smoothstep(42, 130, Math.hypot(x - SHELVES.TERRACE_X, z - SHELVES.TERRACE_Z));
  return height + (SHELVES.TERRACE_HEIGHT - height) * terrace;
}

const shelfFlat = (height) => Math.floor((height - SHELVES.FLAT_OFFSET) / SHELVES.STEP) * SHELVES.STEP + SHELVES.FLAT_OFFSET;

function shelfColumn(x, z, macroY) {
  const height = shelfHeight(x, z);
  const slope = Math.max(0.04, Math.min(0.8, Math.hypot(shelfHeight(x + 10, z) - height, shelfHeight(x, z + 10) - height) / 10));
  const flat = shelfFlat(height);
  const wall = fbm2(x * 0.0062 + 44.7, z * 0.0062 + 3.4, 2);

  // A stack of slabs, one per grid cell at most
  const cx = Math.floor(x / SHELVES.STACK_CELL), cz = Math.floor(z / SHELVES.STACK_CELL);
  const px = (cx + 0.5 + (hash2(cx + 9103, cz) - 0.5) * 0.4) * SHELVES.STACK_CELL;
  const pz = (cz + 0.5 + (hash2(cx, cz + 9103) - 0.5) * 0.4) * SHELVES.STACK_CELL;
  let near = Math.min(Math.hypot(px - SPAWN_X, (pz - SPAWN_Z) * 0.45) - 40, Math.hypot((px - SHELVES.SLAB_X) * 0.4, pz - SHELVES.SLAB_Z) - 40);
  for (const [tx, tz] of SHELVES.TOWERS) near = Math.min(near, Math.hypot(px - tx, pz - tz));
  let stackRadius = 0, stackTop = -999;
  if (hash2(cx, cz + 9203) < 0.65 && near > 75 && Math.hypot(x - px, z - pz) < 60) {
    stackRadius = 14 + 12 * hash2(cx + 9203, cz);
    stackTop = shelfFlat(shelfHeight(px, pz)) - macroY
      + SHELVES.STACK_LAYER * (1 + Math.floor(hash2(cx + 9301, cz) * 2.99));
  }
  const slabNear = Math.abs(x - SHELVES.SLAB_X) < SHELVES.SLAB_LONG + 30 && Math.abs(z - SHELVES.SLAB_Z) < SHELVES.SLAB_WIDE + 30;
  return {
    flat: flat - macroY,
    behind: (height - flat) / slope,                // From the edge of this step
    ahead: (flat + SHELVES.STEP - height) / slope,  // To the foot of the next
    // Not on nearly level land, where a small hollow could end up with overhanging walls all round
    undercut: SHELVES.UNDERCUT * smoothstep(0, 0.2, wall) * smoothstep(0.06, 0.14, slope),
    ramp: SHELVES.RAMP * smoothstep(0.03, 0.18, -wall),
    stackRadius, stackTop, sx: x - px, sz: z - pz, cx, cz, slabNear,
    bedrock: flat - macroY - SHELVES.STEP - 12,
    top: Math.max(flat - macroY + SHELVES.STEP, stackTop, slabNear ? SHELVES.SLAB_Y + 110 : 0),
  };
}

function shelfDensity(x, y, z, c) {
  const { STEP, STACK_LAYER } = SHELVES;
  const rough = noise3D(x * 0.03, y * 0.012, z * 0.03, SEED + 2203) * 9 + noise3D(x * 0.07, y * 0.06, z * 0.07, SEED + 2309) * 2;
  const up = y - c.flat - rough * 0.1;
  const own = Math.min(-up * 0.07, (c.behind + rough * 0.6 - c.undercut * smoothstep(0.42, 0.62, -up / STEP)) * 0.06);
  const next = Math.min((STEP - up) * 0.07, (c.ramp * (1 - up / STEP) + rough * 0.6 - c.ahead) * 0.06);
  let d = Math.max(own, next, (-STEP - up) * 0.07);

  if (c.stackRadius > 0) {
    const below = c.stackTop - y;
    const layer = Math.floor(below / STACK_LAYER);
    const ox = (hash2(c.cx + layer * 31, c.cz + 9407) - 0.5) * 10, oz = (hash2(c.cx + 9407, c.cz + layer * 31) - 0.5) * 10;
    const neck = smoothstep(0.55, 0.8, below / STACK_LAYER - layer);
    const radius = c.stackRadius * (0.75 + 0.45 * hash2(c.cx + layer * 31, c.cz + 9511)) + 3 - neck * 6;
    d = Math.max(d, Math.min((radius + rough * 0.4 - Math.hypot(c.sx - ox, c.sz - oz)) * 0.06, (below + rough * 0.1) * 0.07));
  }
  if (c.slabNear) {
    const rx = x - SHELVES.SLAB_X, ry = y - SHELVES.SLAB_Y, rz = z - SHELVES.SLAB_Z;
    const cos = Math.cos(SHELVES.SLAB_LEAN), sin = Math.sin(SHELVES.SLAB_LEAN);
    const across = rx * sin + ry * cos; // The high end points to -x
    const slab = Math.min(
      SHELVES.SLAB_LONG + rough * 1.5 - Math.abs(rx * cos - ry * sin),
      SHELVES.SLAB_WIDE + rough - Math.abs(rz),
      SHELVES.SLAB_THICK + rough * 0.25 - Math.abs(across)
    );
    const prop = Math.min(15 + rough * 0.7 + Math.max(0, -across - 20) * 0.12 - Math.hypot(x - SHELVES.SLAB_PROP_X, rz), -across);
    d = Math.max(d, slab * 0.06, prop * 0.06);
  }
  return Math.max(-1.8, Math.min(2.5, d));
}

export function sampleColumnContext(x, z) {
  const macroY = getMacroElevation(x, z);
  if (Math.hypot(x - SANCTUM_X, z - SANCTUM_Z) < 190) {
    return { macroY, inSanctum: true, top: 30, karstFloor: 0 };
  }

  const weights = regionTint(x, z);
  let top = -999;  // Nothing but air above this
  let bedrock = 0; // Nothing but rock below this
  let shelf = null;
  if (weights.shelves > 0.001) {
    shelf = shelfColumn(x, z, macroY);
    top = Math.max(top, shelf.top);
    bedrock += shelf.bedrock * weights.shelves;
  }
  let canyon = null;
  let strataPhase = 0;
  if (weights.warm > 0.001) {
    canyon = canyonColumn(x, z);
    strataPhase = fbm3(x * 0.005, 0, z * 0.005, SEED + 51, 2) * 1.2;
    top = Math.max(top, canyon.rim);
    // Has to stay below whatever the canyons carve
    const riftNear = 1 - smoothstep(180, 420, canyon.rift);
    bedrock += (canyon.floor + (Math.min(canyon.floor, canyon.riftFloor) - canyon.floor) * riftNear - 12) * weights.warm;
  }
  let cave = null;
  if (weights.caves > 0.001) {
    cave = caveColumn(x, z, weights.caves, weights.warm);
    top = Math.max(top, cave.top + 4);
    bedrock += cave.bedrock * weights.caves;
  }
  let spire = null;
  if (weights.spires > 0.001) {
    spire = spireColumn(x, z);
    top = Math.max(top, spire.top);
    bedrock += spire.bedrock * weights.spires;
  }
  let arch = null;
  if (weights.arches > 0.001) {
    arch = archColumn(x, z);
    top = Math.max(top, arch.highest);
    bedrock += arch.bedrock * weights.arches;
  }
  let dune = null;
  if (weights.dunes > 0.001) {
    dune = duneColumn(x, z);
    top = Math.max(top, dune.top);
    bedrock += dune.bedrock * weights.dunes;
  }
  let crater = null;
  if (weights.crater > 0.001) {
    crater = craterColumn(x, z, macroY);
    top = Math.max(top, crater.top);
    bedrock += crater.bedrock * weights.crater;
  }
  if (weights.caves > 0.3) bedrock = Math.min(bedrock, cave.bedrock); // Tunnels run on into the canyon rock
  return { macroY, inSanctum: false, weights, shelf, canyon, strataPhase, cave, spire, arch, dune, crater, top, karstFloor: Math.max(-155, bedrock) };
}

export function sampleWorldDensityWithColumn(x, y, z, col) {
  const localY = y - col.macroY;
  if (col.inSanctum) return (10 - localY) * 0.15;
  if (localY <= col.karstFloor - TERRAIN_CFG.FLOOR_CUTOFF) return 2.5;
  if (localY >= col.top + TERRAIN_CFG.CEIL_CUTOFF) return -1.8;

  const { weights, shelf, canyon, cave, spire, arch, dune, crater } = col;
  let d = 0;
  if (shelf) d += shelfDensity(x, localY, z, shelf) * weights.shelves;
  if (canyon) d += canyonDensity(x, localY, z, canyon, col.strataPhase) * weights.warm;
  if (spire) d += spireDensity(x, localY, z, spire) * weights.spires;
  if (arch) d += archDensity(x, localY, z, arch) * weights.arches;
  if (dune) d += duneDensity(x, localY, z, dune) * weights.dunes;
  if (crater) d += craterDensity(x, localY, z, crater) * weights.crater;
  if (cave) {
    d += caveDensity(x, localY, z, cave, weights.caves, weights.spires) * weights.caves;
    d = Math.min(d, Math.max(-1.8, -caveOpen * 0.065));
  }
  return Math.max(d, (col.karstFloor - localY) * 0.32);
}

export function sampleWorldDensity(x, y, z) {
  return sampleWorldDensityWithColumn(x, y, z, sampleColumnContext(x, z));
}

// Top of the rock that stands solid all the way up from bedrock, read off the same 5m lattice as the meshes.
// Pruning and slopes can still move the real mesh a little; use collision where an exact floor matters.
export function findTopSurfaceY(x, z) {
  const col = sampleColumnContext(x, z);
  const { LOCAL_Y_MIN } = TERRAIN_CFG;
  const at = (ly) => sampleWorldDensityWithColumn(x, col.macroY + ly, z, col);
  let ly = LOCAL_Y_MIN + Math.floor((col.karstFloor - LOCAL_Y_MIN) / VOXEL_SIZE) * VOXEL_SIZE;
  let d = at(ly);
  for (;;) {
    const above = at(ly + VOXEL_SIZE);
    if (above <= 0) return col.macroY + ly + VOXEL_SIZE * Math.max(0, d / (d - above));
    ly += VOXEL_SIZE;
    d = above;
  }
}

export function raymarchWorldDensity(origin, dir, nearDist, farDist, outPoint = null, step = 14) {
  let prevT = nearDist;
  for (let t = nearDist; t <= farDist; ) {
    const px = origin.x + dir.x * t;
    const py = origin.y + dir.y * t;
    const pz = origin.z + dir.z * t;
    const macroY = getMacroElevation(px, pz);
    if (py - macroY >= 455) {
      prevT = t;
      t += 48;
      continue;
    }
    if (sampleWorldDensity(px, py, pz) > 0) {
      let lo = prevT;
      let hi = t;
      for (let k = 0; k < 4; k++) {
        const mid = (lo + hi) * 0.5;
        if (sampleWorldDensity(origin.x + dir.x * mid, origin.y + dir.y * mid, origin.z + dir.z * mid) > 0) {
          hi = mid;
        } else {
          lo = mid;
        }
      }
      if (outPoint) {
        outPoint.set(origin.x + dir.x * hi, origin.y + dir.y * hi, origin.z + dir.z * hi);
      }
      return hi;
    }
    prevT = t;
    t += step;
  }
  return -1;
}

export function estimateApproxSurfaceY(x, z) {
  const macroY = getMacroElevation(x, z);
  const rSanctum = Math.hypot(x - SANCTUM_X, z - SANCTUM_Z);
  if (rSanctum < 220) return macroY + 10;

  const {
    shelves: shelfWeight, warm: canyonWeight, caves: caveWeight, spires: spireWeight, arches: archWeight, dunes: duneWeight, crater: craterWeight,
  } = regionTint(x, z);
  let approxLocalY = 0;
  if (shelfWeight > 0.001) {
    const c = shelfColumn(x, z, macroY);
    const along = (x - SHELVES.SLAB_X) / Math.cos(SHELVES.SLAB_LEAN);
    const onSlab = Math.abs(along) < SHELVES.SLAB_LONG && Math.abs(z - SHELVES.SLAB_Z) < SHELVES.SLAB_WIDE;
    const slab = SHELVES.SLAB_Y + SHELVES.SLAB_THICK - (x - SHELVES.SLAB_X) * Math.tan(SHELVES.SLAB_LEAN);
    approxLocalY = Math.max(c.flat, Math.hypot(c.sx, c.sz) < c.stackRadius ? c.stackTop : 0, onSlab ? slab : 0) * shelfWeight;
  }
  if (craterWeight > 0.001) {
    const c = craterColumn(x, z, macroY);
    const y = c.rim.dist < c.rim.radius ? c.rim.top : c.table < c.cap ? c.tableGround + c.tall : c.ground;
    approxLocalY += (y) * craterWeight;
  }
  if (duneWeight > 0.001) {
    const c = duneColumn(x, z);
    approxLocalY += ((c.rock.dist < c.rock.radius ? c.rock.top : c.sand)) * duneWeight;
  }
  if (archWeight > 0.001) {
    const c = archColumn(x, z);
    const open = c.height > 12 && c.sill < c.floor && Math.abs(c.across) < 0.8 && c.hall < 0;
    approxLocalY += ((c.hall > 0 ? c.roof + 56 : c.dist < c.half && !open ? c.top : c.floor)) * archWeight;
  }
  if (caveWeight > 0.001) {
    const c = caveColumn(x, z, caveWeight, 0);
    approxLocalY += (c.court < CAVES.COURT ? c.floor : c.top) * caveWeight;
  }
  if (spireWeight > 0.001) {
    const c = spireColumn(x, z);
    approxLocalY += ((c.a.dist < c.a.radius ? c.a.top : c.floor)) * spireWeight;
  }
  if (canyonWeight > 0.001) {
    const c = canyonColumn(x, z);
    const top = c.rift < CANYON.RIFT_HALF + c.ledge * 7 ? Math.min(c.rim, c.riftFloor)
      : c.line < c.half + c.ledge * 4 ? c.floor : c.rim;
    approxLocalY += (top) * canyonWeight;
  }

  return macroY + approxLocalY;
}

// =========================================================
// NAIVE SURFACE NETS 3D VOLUMETRIC CHUNK MESHER (PURE TYPED ARRAYS)
// =========================================================
const CUBE_EDGES = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
];
const CORNER_OFFSETS = [
  [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0],
  [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1],
];

let _gridBuf = new Float32Array(0);
let _colMacroBuf = new Float32Array(0);
let _visitedBuf = new Uint8Array(0);
let _bfsBuf = new Int32Array(0);
let _vertIdxBuf = new Int32Array(0);
const _cornerVals = new Float32Array(8);

// Extra voxels sampled around the requested chunks so grounding can tell rock anchored next door from floating
// rock. Too small, and collision and visible terrain disagree (22 voxels failed at about 1 place in 100). Larger
// margins slow down loading. Checked at random places by `npm run verify -- survey`.
export const GROUNDING_MARGIN = 2 * CELLS_XZ;

// Builds the invisible CPU collision proxy for n x n chunks starting at (cx, cz), aligned 1:1 to GPU Ring 0's
// terrain-following 5m localY lattice. Returns [{ cx, cz, positions }]; positions is null for an empty chunk.
// Building several chunks in one call shares the grounding margin, so it is much cheaper than n*n calls.
export function buildCollisionChunks(cx, cz, n = 1, margin = GROUNDING_MARGIN) {
  const voxelSize = VOXEL_SIZE;
  const cellsXZ = CELLS_XZ * n;
  const pad = margin + 1;
  const originX = cx * CHUNK_WORLD_SIZE;
  const originZ = cz * CHUNK_WORLD_SIZE;

  const sx = cellsXZ + 2 * pad;
  const sz = sx;
  const colCount = sx * sz;
  const cols = new Array(colCount);

  // Precompute ALL (ix, iz) columns FIRST so vertical bounds are 100% exact across the entire chunk
  let minFloor = Infinity;
  let maxTop = -Infinity;
  for (let iz = 0; iz < sz; iz++) {
    const wz = originZ + (iz - pad) * voxelSize;
    const row = iz * sx;
    for (let ix = 0; ix < sx; ix++) {
      const wx = originX + (ix - pad) * voxelSize;
      const col = sampleColumnContext(wx, wz);
      cols[row + ix] = col;
      if (col.karstFloor < minFloor) minFloor = col.karstFloor;
      if (col.top > maxTop) maxTop = col.top;
    }
  }

  // Align localY to GPU Ring 0's exact (LOCAL_Y_MIN + k * 5.0) terrain-following lattice!
  const yMin = TERRAIN_CFG.LOCAL_Y_MIN;
  const baseMacroY = yMin + Math.floor((minFloor - 20.0 - yMin) / voxelSize) * voxelSize;
  const localCellsY = Math.max(CELLS_Y, Math.ceil((maxTop + 36 - baseMacroY) / voxelSize));
  const sy = localCellsY + 2;
  const totalVoxels = sx * sy * sz;

  if (_gridBuf.length < totalVoxels) {
    _gridBuf = new Float32Array(totalVoxels);
    _visitedBuf = new Uint8Array(totalVoxels);
    _bfsBuf = new Int32Array(totalVoxels);
  }
  if (_colMacroBuf.length < colCount) {
    _colMacroBuf = new Float32Array(colCount);
  }
  const grid = _gridBuf;
  const colFloorY = _colMacroBuf;
  const strideZ = sx * sy;
  const strideY = sx;

  for (let iz = 0; iz < sz; iz++) {
    const wz = originZ + (iz - pad) * voxelSize;
    const zOff = iz * strideZ;
    const row = iz * sx;
    for (let ix = 0; ix < sx; ix++) {
      const wx = originX + (ix - pad) * voxelSize;
      const col = cols[row + ix];
      colFloorY[row + ix] = col.karstFloor;
      for (let iy = 0; iy < sy; iy++) {
        const wy = col.macroY + baseMacroY + (iy - 1) * voxelSize;
        grid[zOff + iy * strideY + ix] = sampleWorldDensityWithColumn(wx, wy, wz, col);
      }
    }
  }

  // 2-Pass 3D Thin-Sheet / Knife-Edge Pruner (eliminates axial AND diagonal 1-voxel paper ribbons & spikes!)
  {
    const toCarve = [];
    const bedrockKeep = 12;
    for (let pass = 0; pass < 2; pass++) {
      toCarve.length = 0;
      // The outermost voxels are left unpruned, exactly like the border of a GPU ring
      for (let iz = 1; iz < sz - 1; iz++) {
        const zOff = iz * strideZ;
        const row = iz * sx;
        for (let iy = 1; iy < sy - 1; iy++) {
          const wy = baseMacroY + (iy - 1) * voxelSize;
          const yzOff = zOff + iy * strideY;
          for (let ix = 1; ix < sx - 1; ix++) {
            if (wy <= colFloorY[row + ix] + bedrockKeep) continue;
            const idx = yzOff + ix;
            if (grid[idx] <= 0) continue;

            const xm = grid[idx - 1] > 0 ? 1 : 0;
            const xp = grid[idx + 1] > 0 ? 1 : 0;
            const ym = grid[idx - strideY] > 0 ? 1 : 0;
            const yp = grid[idx + strideY] > 0 ? 1 : 0;
            const zm = grid[idx - strideZ] > 0 ? 1 : 0;
            const zp = grid[idx + strideZ] > 0 ? 1 : 0;

            const thinAxis = (xm === 0 && xp === 0) || (ym === 0 && yp === 0) || (zm === 0 && zp === 0);
            const neighborCount = xm + xp + ym + yp + zm + zp;
            if (thinAxis || neighborCount <= 2) {
              toCarve.push(idx);
            }
          }
        }
      }
      for (let i = 0; i < toCarve.length; i++) {
        grid[toCarve[i]] = -0.45;
      }
    }
  }

  // 3D Connected-Component Grounding Pass (removes floating rocks)
  {
    const visited = _visitedBuf;
    visited.fill(0, 0, totalVoxels);
    const bfsQueue = _bfsBuf;
    let qHead = 0;
    let qTail = 0;

    const bedrockMargin = 14;
    for (let iz = 0; iz < sz; iz++) {
      const zOff = iz * strideZ;
      for (let ix = 0; ix < sx; ix++) {
        const maxBedrockY = colFloorY[iz * sx + ix] + bedrockMargin;
        // Rock leaving the sampled area counts as anchored, as on the GPU: whatever holds it up is out of sight
        const onBorder = ix === 0 || iz === 0 || ix === sx - 1 || iz === sz - 1;
        for (let iy = 0; iy < sy; iy++) {
          const wy = baseMacroY + (iy - 1) * voxelSize;
          if (wy > maxBedrockY && !onBorder) break;
          const idx = zOff + iy * strideY + ix;
          if (grid[idx] > 0 && !visited[idx]) {
            visited[idx] = 1;
            bfsQueue[qTail++] = idx;
          }
        }
      }
    }

    while (qHead < qTail) {
      const cur = bfsQueue[qHead++];
      const iz = Math.floor(cur / strideZ);
      const rem = cur - iz * strideZ;
      const iy = Math.floor(rem / strideY);
      const ix = rem - iy * strideY;

      if (ix > 0) { const n = cur - 1; if (grid[n] > 0 && !visited[n]) { visited[n] = 1; bfsQueue[qTail++] = n; } }
      if (ix + 1 < sx) { const n = cur + 1; if (grid[n] > 0 && !visited[n]) { visited[n] = 1; bfsQueue[qTail++] = n; } }
      if (iy > 0) { const n = cur - strideY; if (grid[n] > 0 && !visited[n]) { visited[n] = 1; bfsQueue[qTail++] = n; } }
      if (iy + 1 < sy) { const n = cur + strideY; if (grid[n] > 0 && !visited[n]) { visited[n] = 1; bfsQueue[qTail++] = n; } }
      if (iz > 0) { const n = cur - strideZ; if (grid[n] > 0 && !visited[n]) { visited[n] = 1; bfsQueue[qTail++] = n; } }
      if (iz + 1 < sz) { const n = cur + strideZ; if (grid[n] > 0 && !visited[n]) { visited[n] = 1; bfsQueue[qTail++] = n; } }
    }

    for (let idx = 0; idx < totalVoxels; idx++) {
      if (grid[idx] > 0 && !visited[idx]) grid[idx] = -0.8;
    }
  }

  const cX = sx - 1;
  const cY = sy - 1;
  const cZ = sz - 1;
  const totalCells = cX * cY * cZ;
  if (_vertIdxBuf.length < totalCells) {
    _vertIdxBuf = new Int32Array(totalCells);
  }
  const vertIndex = _vertIdxBuf;
  vertIndex.fill(-1, 0, totalCells);
  const cStrideZ = cX * cY;
  const cStrideY = cX;

  const verts = [];
  const cornerVals = _cornerVals;

  // Quads only reference cells within one voxel of the requested chunks, so the margin needs no vertices
  const last = pad + cellsXZ;
  for (let iz = pad - 1; iz < last; iz++) {
    const zOff = iz * strideZ;
    const czOff = iz * cStrideZ;
    for (let iy = 0; iy < cY; iy++) {
      const yzOff = zOff + iy * strideY;
      const cyzOff = czOff + iy * cStrideY;
      for (let ix = pad - 1; ix < last; ix++) {
        const idx = yzOff + ix;
        const v0 = grid[idx];
        const v1 = grid[idx + 1];
        const v2 = grid[idx + strideY];
        const v3 = grid[idx + strideY + 1];
        const v4 = grid[idx + strideZ];
        const v5 = grid[idx + strideZ + 1];
        const v6 = grid[idx + strideZ + strideY];
        const v7 = grid[idx + strideZ + strideY + 1];

        let mask = 0;
        if (v0 > 0) mask |= 1;
        if (v1 > 0) mask |= 2;
        if (v2 > 0) mask |= 4;
        if (v3 > 0) mask |= 8;
        if (v4 > 0) mask |= 16;
        if (v5 > 0) mask |= 32;
        if (v6 > 0) mask |= 64;
        if (v7 > 0) mask |= 128;

        if (mask === 0 || mask === 255) continue;

        cornerVals[0] = v0; cornerVals[1] = v1; cornerVals[2] = v2; cornerVals[3] = v3;
        cornerVals[4] = v4; cornerVals[5] = v5; cornerVals[6] = v6; cornerVals[7] = v7;

        let sumX = 0, sumY = 0, sumZ = 0, crossings = 0;
        for (let e = 0; e < 12; e++) {
          const a = CUBE_EDGES[e][0];
          const b = CUBE_EDGES[e][1];
          const va = cornerVals[a];
          const vb = cornerVals[b];
          if ((va > 0) === (vb > 0)) continue;
          const t = Math.max(0.001, Math.min(0.999, va / (va - vb)));
          const ca = CORNER_OFFSETS[a];
          const cb = CORNER_OFFSETS[b];
          sumX += ca[0] + (cb[0] - ca[0]) * t;
          sumY += ca[1] + (cb[1] - ca[1]) * t;
          sumZ += ca[2] + (cb[2] - ca[2]) * t;
          crossings++;
        }

        if (crossings > 0) {
          const invC = 1 / crossings;
          const ax = sumX * invC;
          const ay = sumY * invC;
          const az = sumZ * invC;
          const m00 = cols[iz * sx + ix].macroY;
          const m10 = cols[iz * sx + (ix + 1)].macroY;
          const m01 = cols[(iz + 1) * sx + ix].macroY;
          const m11 = cols[(iz + 1) * sx + (ix + 1)].macroY;
          const m0 = m00 + (m10 - m00) * ax;
          const m1 = m01 + (m11 - m01) * ax;
          const wy = m0 + (m1 - m0) * az + baseMacroY + (iy - 1 + ay) * voxelSize;
          vertIndex[cyzOff + ix] = verts.length / 3;
          verts.push(
            originX + (ix - pad + ax) * voxelSize,
            wy,
            originZ + (iz - pad + az) * voxelSize
          );
        }
      }
    }
  }

  let positions = [];

  const emitTri = (i0, i1, i2) => {
    positions.push(
      verts[i0 * 3], verts[i0 * 3 + 1], verts[i0 * 3 + 2],
      verts[i1 * 3], verts[i1 * 3 + 1], verts[i1 * 3 + 2],
      verts[i2 * 3], verts[i2 * 3 + 1], verts[i2 * 3 + 2]
    );
  };

  const emitQuad = (a, b, c, d, flip) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (!flip) {
      emitTri(a, b, c);
      emitTri(a, c, d);
    } else {
      emitTri(a, c, b);
      emitTri(a, d, c);
    }
  };

  const emitChunk = (x0, z0) => {
    for (let iz = z0; iz < z0 + CELLS_XZ; iz++) {
      for (let iy = 1; iy <= localCellsY; iy++) {
        for (let ix = x0; ix < x0 + CELLS_XZ; ix++) {
          const gIdx = iz * strideZ + iy * strideY + ix;
          const solid0 = grid[gIdx] > 0;

          if (solid0 !== (grid[gIdx + 1] > 0)) {
            emitQuad(
              vertIndex[(iz - 1) * cStrideZ + (iy - 1) * cStrideY + ix],
              vertIndex[(iz - 1) * cStrideZ + iy * cStrideY + ix],
              vertIndex[iz * cStrideZ + iy * cStrideY + ix],
              vertIndex[iz * cStrideZ + (iy - 1) * cStrideY + ix],
              !solid0
            );
          }
          if (solid0 !== (grid[gIdx + strideY] > 0)) {
            emitQuad(
              vertIndex[(iz - 1) * cStrideZ + iy * cStrideY + (ix - 1)],
              vertIndex[iz * cStrideZ + iy * cStrideY + (ix - 1)],
              vertIndex[iz * cStrideZ + iy * cStrideY + ix],
              vertIndex[(iz - 1) * cStrideZ + iy * cStrideY + ix],
              !solid0
            );
          }
          if (solid0 !== (grid[gIdx + strideZ] > 0)) {
            emitQuad(
              vertIndex[iz * cStrideZ + (iy - 1) * cStrideY + (ix - 1)],
              vertIndex[iz * cStrideZ + (iy - 1) * cStrideY + ix],
              vertIndex[iz * cStrideZ + iy * cStrideY + ix],
              vertIndex[iz * cStrideZ + iy * cStrideY + (ix - 1)],
              !solid0
            );
          }
        }
      }
    }
  };

  const chunks = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      positions = [];
      emitChunk(pad + i * CELLS_XZ, pad + j * CELLS_XZ);
      chunks.push({ cx: cx + i, cz: cz + j, positions: positions.length > 0 ? new Float32Array(positions) : null });
    }
  }
  return chunks;
}
