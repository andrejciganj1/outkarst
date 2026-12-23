# AGENTS.md

Guide for AI coding agents working in this repository.

## Project Overview

**OUTKARST** is a 100% client-side Three.js + Vite first-person 3D stealth & exploration game (no backend, no external texture/audio assets — everything is procedural).

## Commands

```bash
npm run dev      # Vite dev server (port 5173)
npm run check    # ESLint + unit tests + production build (~5s). Run before every commit; CI runs the same.
npm run pits     # Searches the map for pits a player cannot climb out of (~40s). Run after changing terrain or climbing.
npm run verify   # Live WebGPU check in headless Chrome (~70s): errors, CPU/GPU parity, frame cost, screenshots
```

## Workflow

1. `npm run check` after any change. `npm run verify` as well after touching shaders, materials, terrain, collision, the player or boot; then **look at** the screenshots in `.verify/`.
2. While iterating, verify one scene (`npm run verify -- canyon`) or any spot (`npm run verify -- --at=x,z,yaw,pitch`). `--json` adds sample coordinates of mismatched terrain.
3. For anything else at runtime, open `?debug=1` and use `window.__outkarst` (`player`, `world`, `watcher`, `laserTowers`, `parity()`, `frameStats()`).
4. **Pushing to `main` deploys to the public site.** CI cannot run `verify` (no GPU), so run it locally first, once with `--dist` to test the built bundle.
5. Known problems and next steps live in `ROADMAP.md`. Update it when you finish or discover something.

## Architecture

- `index.html` / `src/main.js` / `src/style.css` — Entry point, `THREE.WebGPURenderer` (`three/webgpu` + `three/tsl`), staged async boot (`bootGame`), HUD, save/load (`localStorage` key `outkarst_save_v5`), and main loop.
- `src/sky.js` — Nebula background, starfield, dust motes and Neutron Star Pulsar with its light (TSL accretion disk + polar jets).
- `src/collision.js` — `CollisionCache` streams the 3x3 collision chunks around the player from 3 Web Workers; `ChunkCollider` is a grid-accelerated raycast target (~10x cheaper than `THREE.Mesh`). `rockBetween` is the line of sight for the Arbiter and towers: the collision mesh near the player, raw density further away. Do not test sight with `raymarchWorldDensity` alone, it misses rock right in front of the player.
- `src/debug.js` — `window.__outkarst`, loaded only with `?debug=1`. `tools/verify.mjs` drives it.
- `src/gpuTerrain.js` / `src/terrainMath.js` / `src/chunkWorker.js` / `src/volumetricWorld.js` — Core 15 km WebGPU 3D volumetric terrain engine:
  - **Bit-exact 32-bit integer hash (`hashU32`)** shared between CPU (`terrainMath.js`) and GPU (`gpuTerrain.js`) so collision, spawn, towers, minimap, and GPU visuals generate the exact same world.
  - `gpuTerrain.js`: **5-Ring GPU-Resident Clipmap** running WGSL compute passes (2D column prepass → 3D SDF → 2-pass thin-sheet/spike pruner → GPU parallel bedrock grounding → Surface Nets → `drawIndirect` directly into Three.js `StorageBufferAttribute` + `IndirectStorageBufferAttribute`, zero CPU readback):
    - Sizes are in `RING_CONFIGS`: voxels of `5m`, `10m`, `25m`, `60m` and `140m` (~17.8 km across). Ring 0 is an exact `5m` lattice match to CPU collision; rings 0 to 2 cast shadows. Each ring has its own vertex cap (`maxVerts`); check real counts before changing a grid size.
    - A ring is rebuilt one compute step per frame while the old mesh stays visible, and only at once after a jump (load, respawn). Rebuilding in one go stutters.
    - The area covered by the finer ring is hidden in the vertex shader (`gridCell`, `userData.hole` in `terrainMaterial.js`), so a ring does not need a rebuild when the finer one moves.
  - `volumetricWorld.js`: Combines `GPUClipmapTerrain`, a TSL `macroMesh` far horizon (`7.8 km -> 9.2 km` fade), crystals, Speed Surge buffs, the Sanctum, and the collision lookups.
- **Regions** (`REGIONS`, `docs/WORLD-15KM.md`): each region is its own density recipe, mixed by a weight per column. The weights add up to 1. Shelves (`SHELVES`, `shelfColumn`, `shelfDensity`): steps of `STEP` metres that are level in world height, not relative to `macroY`, so they turn falling land into a staircase; walls are undercut or ramped by noise, but never undercut on nearly level land, or hollows become pits. Canyons (`CANYON`, `canyonColumn`, `canyonDensity` in both `terrainMath.js` and `gpuTerrain.js`), using the same weight as the warm rock colour. Their walls step back every `LEDGE_HEIGHT` metres, which must stay below `CLIMB_RANGE`, or canyons become pits. Spires (`SPIRES`, `spireColumn`, `pillarDensity`): each column knows its two nearest pillars. Ledges need about 9m of depth to stand on everywhere on the 5m grid (the giant spire has that, the small pillars do not). `col.top` is the height above which there is only air; a shape that rises above it is cut flat. Arches (`ARCHES`, `archColumn`, `archDensity`): slanted parallel fins with openings, roofed halls, one giant arch, and clearings for the towers standing there (`ARCHES.TOWERS` must match `src/towers.js`). Dunes (`DUNES`, `duneSand`, `duneColumn`): steep sides face away from the Arbiter, which is what hides the player; sand is flagged by a negative packed colour and gets ripples instead of rock relief. Crater (`CRATER`, `craterGround`, `craterColumn`): round, centred on the Sanctum, so its weight overrides the wandering border; the gaps in the rim are placed by hand (`CRATER.GAPS`).
- `src/terrainMaterial.js` — Terrain look: per-pixel rock relief, cracks and grit, smoothed shading normals, faint cave light. The vertex `color` attribute is not a plain colour: x is a packed colour, yzw the smooth normal (written by `emitQuad`). Region colours come from `regionTint`, which exists in both `terrainMath.js` and `gpuTerrain.js`.
- `src/climbing.js` — Free climbing on terrain (hold `W` at a steep wall): 30m of vertical wall per stamina bar, down to 0.3x the cost on leaning rock and rising to 3x on roofs (`climbCost`), `Space` jumps off, `C` lets go, ledges are pulled onto. Towers are not climbable. `updateHead` keeps the camera about 0.55m from rock while climbing, or it would show the inside of overhangs.
- `src/picks.js` — The two climbing picks: each is planted at a raycast point on the rock and stays there while the player climbs past; `pace` drives the climbing speed (slow while a pick swings, a pull after each hit), and `onPick` jolts the camera and plays the sound.
- `src/player.js` — First-person controller with a short hop, 60m Grappling Hook (LMB, Space vaults; it breaks out of canyon rock and sand, `softGround` and `src/hookSlip.js`, except in the blended borders), sprint/stamina (`maxStamina`, set by the mana collected), Speed Surge buff, flashlight, and substepped mesh collision (swept downward floor raycast + dual-height waist/eye horizontal raycasts + ceiling raycast).
- `src/hook.js` — How the hook looks: launcher, rope and claw, with a short flight, a bite and a reel-in. Only for show, the pull starts at once.
- `src/mana.js` — 18 mana (`MANA_SITES`, three per kind of terrain, fixed places). The stamina bar starts at `START_STAMINA` and is full after `MANA_FOR_FULL`. Climbing costs are shares of the player's own bar, so `CLIMB_RANGE` never shrinks: a shorter climb turns ledges into traps. Climbing unlocks at `MANA_FOR_CLIMBING` and the hook at `MANA_FOR_HOOK`; the first four can be reached on foot, but on foot one can also drop into places with no way out, so until the hook is unlocked holding `B` leads back to the last mana or the start. Debug URLs start without either: add `&mana=5`. The HUD pointer (`pointerPlace`) shows the nearest one.
- `src/watcher.js` — **The Arbiter**: a black core with one glowing opening that points along the beam. `LOOKS` holds colours, crown and burn per state; `menace` (0..1, how close the beam passes, hidden or not) drives sound and camera shake. Its two shadow maps are drawn only when the player moved, the beam turned or `gpuTerrain.version` changed; anything new that casts a moving shadow must set `needsUpdate`.
- `src/crown.js` — its 26 spikes, which lean where it looks and fold around the beam when it locks on. `src/burn.js` — the burning ground: a trail of segments read by the terrain material, plus embers and smoke. Only for show, it does not hurt. It is hidden where the Arbiter's light does not reach: the terrain material reads his shadow (`userData.setBurn`), so his shadow node is shared, and must stay non-enumerable on the light or three's cache key recurses forever.
- `src/haze.js` — aerial haze and valley mist, added per material with `addHaze` (no `scene.fogNode`). The sky fades to the same colour (`hazeColor`); change both together. `src/quality.js` lowers the resolution when frames are slow.
- `src/towers.js` — 36 climbable Laser Sentinel Towers, small copies of the Arbiter: a black core with an eye that looks where it aims, and the same `Crown` (horns, thorns, eye and glowing seams are not solid; the seams go out when disabled) (shared geometries, 4-sided spiral ramps, spatial collision registration, thin predictive+spread lasers, `E`/LMB disable). Beams are camera-facing ribbons built in view space with a capped on-screen width, since they are aimed at the player's eyes.
- `src/minimap.js` — Circular North-up Shadow Minimap (`M`), pre-baked `256×256` macro elevation + Arbiter shadow raymarch.
- `src/audio.js` — Procedural Web Audio synthesizer.
- `terrain-lab.html` / `webgpu-lab.html` / `src/lab/*` — Standalone 3D Volumetric & WebGPU Compute Terrain Labs.

## Invariants & Conventions

- **No `R` restart hotkey**: Intentionally omitted to prevent accidental run resets.
- **Original IP only**: Keep all entity names and visuals original (The Arbiter / Astral Prism / Sanctum — no Tolkien/LOTR terminology).
- **Single source of truth between CPU & GPU terrain**: Always keep `hashU32` / `hash2` / `hash3`, `SPAWN_X`/`SPAWN_Z`, `SANCTUM_X`/`SANCTUM_Z`, and the Ring 0 terrain-following `5.0m` `localY` lattice (`-165 + k * 5.0` + bilinear `macroY`) strictly synchronized between `terrainMath.js` and `gpuTerrain.js` (import constants into `gpuTerrain.js` — never hardcode copies in WGSL). Any drift shifts CPU collision relative to GPU visuals and causes floating or clipping.
- **Collision matches rendered meshes**: Do not use raw `sampleWorldDensity` for collision push-out or grapple targets in `player.js` — pruned thin sheets and erased floating blobs still have raw density `> 0` and would create invisible mid-air walls/floors.
- **`three@0.170.0` WebGPU/TSL gotchas**:
  - Do not read `normalWorld` on `terrainMat` (`flatShading: true` without a `normal` vertex attribute); use `positionWorld` / `vertexColor()` instead.
  - Avoid `scene.fogNode` referencing `positionWorld` (breaks `Sprite`/`Points` shader compile in r170); use `THREE.FogExp2`.
  - `three/addons/tsl/display/BloomNode.js` in r170 imports `PostProcessingUtils` from `'three'` instead of `'three/webgpu'` (causes duplicate-module black screen in Vite dev unless Three.js is upgraded).
- **Collision grounding needs neighbours**: `buildCollisionChunks` samples a one-chunk margin (`GROUNDING_MARGIN`) so rock anchored in the next chunk stays solid, and both CPU and GPU treat rock leaving the sampled area as anchored. Keep the two in step, including the Ring 0 spread pass count: fixed scenes can look perfect while other places are 40% wrong, so use `npm run verify -- survey` (fails above 0.5%, ignoring differences of up to 24 vertices, which are rounding).
- **Heights**: `findTopSurfaceY` is an estimate (usually within 1-2m, sometimes off by more where rock was pruned). Anything the player stands on or starts from must use collision (`_snapToFloor`). `_escapeRock` gets a player out of solid rock: back to where they last stood, or straight up if that is unknown or close.
- **Changing the world is a breaking change**: saves hold absolute coordinates. A golden-hash test guards the density field; if the change is deliberate, update the hash and bump `SAVE_KEY`.
- **Debug URL Spawn & 1m Calibration Cube**: Use `?x=<x>&y=<y>&z=<z>&yaw=<deg>&pitch=<deg>&autostart=1` (or `?pos=x,y,z` / omit `y` for surface auto-place) to spawn directly at any bug coordinate without overwriting `localStorage` saves. Add `&box=1` for a magenta **1m calibration cube** raycasted onto the CPU collision floor 4.5m ahead — if the cube floats above or sinks into the visual terrain, CPU collision and GPU terrain have diverged.
- **GitHub Pages compatibility**: Keep `base: './'` in `vite.config.js` and relative links (`./index.html`) so both root and `/<repo>/` subpath hosting work cleanly.
