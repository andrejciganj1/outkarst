/**
 * 3D Volumetric Terrain Density Field (SDF)
 * Returns > 0 for SOLID rock/architecture, <= 0 for AIR (caves, wormholes, shafts, canyons).
 * Produces true overhangs, swiss-cheese wormholes, BLAME!-style stacked strata,
 * looping cave labyrinths, natural arches, and multi-level platforming as ONE unified mesh!
 */

function hash3(ix, iy, iz, seed) {
  const n = Math.sin(ix * 127.1 + iy * 311.7 + iz * 74.7 + seed * 19.19) * 43758.5453123;
  return n - Math.floor(n);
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

  return (nxy0 + (nxy1 - nxy0) * uz) * 2 - 1; // [-1, 1]
}

function fbm3(x, y, z, seed, octaves = 3) {
  let val = 0;
  let amp = 0.55;
  let freq = 1.0;
  for (let i = 0; i < octaves; i++) {
    val += amp * noise3D(x * freq, y * freq, z * freq, seed + i * 7.3);
    freq *= 2.03;
    amp *= 0.48;
  }
  return val;
}

// 3D Gyroid minimal surface — naturally creates infinite looping 3D labyrinth tunnels & bridges!
function gyroid(x, y, z) {
  return (
    Math.sin(x) * Math.cos(y) +
    Math.sin(y) * Math.cos(z) +
    Math.sin(z) * Math.cos(x)
  );
}

export const PRESETS = {
  huntedWorld: {
    name: 'HUNTED WORLD',
    seed: 42,
    verticality: 1.30,
    wormholes: 0.36,
    strata: 0.16,
    gyroidMix: 0.92,
    caveScale: 1.60,
    terraceFlatness: 0.45,
    openBasins: 0.65,
    highBridges: 0.80,
  },
  swissCheese: {
    name: 'SWISS CHEESE',
    seed: 42,
    verticality: 1.25,
    wormholes: 0.65,
    strata: 0.25,
    gyroidMix: 0.72,
    caveScale: 1.45,
    terraceFlatness: 0.45,
    openBasins: 0.55,
    highBridges: 0.75,
  },
  blame: {
    name: 'BLAME! STRATA',
    seed: 108,
    verticality: 1.25,
    wormholes: 0.40,
    strata: 0.92,
    gyroidMix: 0.68,
    caveScale: 1.10,
    terraceFlatness: 0.85,
    openBasins: 0.48,
    highBridges: 0.90,
  },
  labyrinth: {
    name: 'ABYSSAL LABYRINTH',
    seed: 77,
    verticality: 1.15,
    wormholes: 0.75,
    strata: 0.45,
    gyroidMix: 0.95,
    caveScale: 1.25,
    terraceFlatness: 0.55,
    openBasins: 0.32,
    highBridges: 0.65,
  },
};

export const WORLD_MIN_Y = 0;
export const WORLD_MAX_Y = 216;

/**
 * Evaluates 3D solid density at world coordinates (x, y, z).
 * Positive = SOLID rock/structure; Negative = AIR / walkable open space.
 */
export function sampleDensity(x, y, z, cfg) {
  const seed = cfg.seed;

  // Solid bedrock floor at the very bottom & open sky at the top
  if (y <= 4) return 1.5;
  if (y >= WORLD_MAX_Y - 6) return -1.5;

  const scale = 0.011 / Math.max(0.4, cfg.caveScale);

  // 1. Macro vertical canyon & mountain envelope (gradually tapers off toward sky)
  const yNorm = y / WORLD_MAX_Y; // 0..1
  const baseSlope = (0.62 - yNorm * (0.95 / Math.max(0.5, cfg.verticality))) * 1.45;

  // 2. 3D Warped Rock Mass (creates huge overhangs, pillars & dramatic cliffs)
  const warpX = fbm3(x * 0.006, y * 0.006, z * 0.006, seed + 3.1, 2) * 34;
  const warpZ = fbm3(x * 0.006 + 17, y * 0.006, z * 0.006 - 11, seed + 9.4, 2) * 34;
  const wx = x + warpX;
  const wz = z + warpZ;

  const macroRock = fbm3(wx * 0.0065, y * 0.0045, wz * 0.0065, seed, 3) * 1.15;

  // 3. BLAME!-Style Stacked Walkable Horizontal Strata / Multi-Level Floors!
  //    Creates repeating horizontal shelves every ~34m vertically, broken up by 3D noise
  const levelFreq = (Math.PI * 2) / 36;
  const rawStrata = Math.cos(y * levelFreq + fbm3(x * 0.005, 0, z * 0.005, seed + 51, 2) * 1.4);
  // Flatten shelf tops when terraceFlatness is high
  const sharpStrata = Math.sign(rawStrata) * Math.pow(Math.abs(rawStrata), 1.0 - cfg.terraceFlatness * 0.55);
  const strataTerm = sharpStrata * 0.52 * cfg.strata;

  let d = baseSlope + macroRock + strataTerm;

  // 4. Infinite Looping 3D Gyroid Labyrinth & Multi-Level Natural Bridges!
  //    Stronger tunnel connectivity in LOWER levels (y < 90m) so the subterranean floor is the most connected!
  if (cfg.gyroidMix > 0.02) {
    const gScale = 0.028 / Math.max(0.5, cfg.caveScale);
    const g1 = gyroid(wx * gScale, y * gScale * 1.15, wz * gScale);
    const lowTunnelBoost = 1.0 + Math.max(0, 1.0 - y / 95) * 0.45;
    const gyroidCarve = (0.58 - Math.abs(g1)) * 1.15 * cfg.gyroidMix * lowTunnelBoost;
    d -= Math.max(0, gyroidCarve);
  }

  // 4B. Natural Sloping Rock Ramps connecting lower, mid, and upper levels organically!
  //     Tilted 3D wave shelves (~20 deg slope) fuse into cliff faces as climbable ledges!
  if (y > 18 && y < 175) {
    const rampWave = Math.sin(y * 0.075 + x * 0.022 + z * 0.018 + seed * 0.5);
    if (rampWave > 0.72) {
      const rampBoost = (rampWave - 0.72) / 0.28;
      // Confine ramps near existing cliff edges (where d is near 0) so they hug cliffs naturally!
      const nearSurface = Math.exp(-d * d * 1.8);
      d += rampBoost * nearSurface * 0.75;
    }
  }

  // 5. Swiss-Cheese 3D Wormholes (extra-connected in lower levels for subterranean traversal!)
  if (cfg.wormholes > 0.02) {
    const wA = fbm3(x * scale, y * scale * 0.9, z * scale, seed + 101, 2);
    const wB = fbm3(x * scale + 31.4, y * scale * 0.9 - 12.7, z * scale + 19.2, seed + 211, 2);
    const wormDist = Math.hypot(wA, wB);
    const lowBoost = y < 80 ? 1.25 : 1.0;
    const tunnelRadius = (0.24 + cfg.wormholes * 0.26) * lowBoost;
    if (wormDist < tunnelRadius) {
      const carve = (1 - wormDist / tunnelRadius) * 2.4;
      d -= carve;
    }
  }

  // 6. Colossal Vertical Chasm Shafts / Skylights
  const shaftN1 = noise3D(x * 0.009, 0.5, z * 0.009, seed + 307);
  const shaftN2 = noise3D(x * 0.009 + 14.2, 0.5, z * 0.009 - 9.8, seed + 409);
  const shaftDist = Math.hypot(shaftN1, shaftN2);
  if (shaftDist < 0.22) {
    d -= (1 - shaftDist / 0.22) * 2.2;
  }

  // 7. Macro Open Basins & Wide Canyon Valleys (300m-700m open sightlines for Laser Towers & the Eye!)
  if (cfg.openBasins > 0.02) {
    const basinNoise = fbm3(x * 0.0017, 0.25, z * 0.0017, seed + 613, 2);
    const threshold = 0.55 - cfg.openBasins * 0.72;
    const rawOpen = Math.max(0, Math.min(1, (basinNoise - threshold) / 0.42));
    const openMask = rawOpen * rawOpen * (3 - 2 * rawOpen);

    if (openMask > 0.001) {
      const valleyFloor = 24 + fbm3(x * 0.006, 0.0, z * 0.006, seed + 701, 2) * 14;
      const openAirTarget = (valleyFloor - y) * 0.065;
      d = d * (1 - openMask * 0.88) + openAirTarget * (openMask * 0.88);
    }
  }

  // 8. High-Altitude Natural Sky-Bridge Network (connects upper cliffs & spans across chasms!)
  //    Ridged 2D web confined to two high elevation bands (~112m & ~158m) so upper levels are
  //    traversable instead of isolated peaks!
  if ((cfg.highBridges ?? 0) > 0.02 && y > 82 && y < 192) {
    const bWeb1 = 1.0 - Math.abs(fbm3(x * 0.0052, 0.1, z * 0.0052, seed + 809, 2));
    const bWeb2 = 1.0 - Math.abs(fbm3(x * 0.0046 + 19.3, 0.4, z * 0.0046 - 11.7, seed + 919, 2));

    // Gently undulating bridge deck altitudes so they connect smoothly into neighboring ridges
    const deckY1 = 112 + noise3D(x * 0.004, 0, z * 0.004, seed + 823) * 16;
    const deckY2 = 158 + noise3D(x * 0.004, 1, z * 0.004, seed + 941) * 16;

    const band1 = Math.exp(-Math.pow((y - deckY1) / 7.5, 2));
    const band2 = Math.exp(-Math.pow((y - deckY2) / 7.0, 2));

    const ribbon1 = Math.max(0, (bWeb1 - 0.82) / 0.18) * band1;
    const ribbon2 = Math.max(0, (bWeb2 - 0.84) / 0.16) * band2;

    const bridgeSolid = Math.max(ribbon1, ribbon2) * 2.1 * cfg.highBridges;
    if (bridgeSolid > 0.01) {
      d = Math.max(d, bridgeSolid - 0.45);
    }
  }

  return d;
}
