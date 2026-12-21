# AGENTS.md

Guide for AI coding agents working in this repository.

## Project Overview

**OUTKARST** is a 100% client-side Three.js + Vite first-person 3D stealth & exploration game (no backend, no external texture/audio assets — everything is procedural).

## Commands

```bash
npm install      # Install dependencies (three, vite)
npm run dev      # Start Vite dev server (default port 5173)
npm run build    # Build multi-page production bundle into dist/
npm run preview  # Preview dist/ locally
```

## Architecture

- `index.html` / `src/main.js` / `src/style.css` — Entry point, renderer, cosmic nebula sky dome, starfield, Neutron Star Pulsar, staged async boot (`bootGame`), HUD, save/load (`localStorage` key `hunted_save_v3`), and main loop.
- `src/terrainMath.js` / `src/chunkWorker.js` / `src/volumetricWorld.js` — Core 20 km 3D volumetric terrain engine:
  - `terrainMath.js`: Pure-JS (no Three.js imports) 3D SDF density field (`getMacroElevation`, `sampleColumnContext`, `sampleWorldDensityWithColumn`, `raymarchWorldDensity`, `findTopSurfaceY`) and Naive Surface Nets mesher (`buildVolumetricChunkData`) with global `voxelSize`-snapped `baseMacroY`, dynamic `localCellsY`, 3D thin-sheet/knife-edge pruner, and sloped-bedrock BFS grounding pass.
  - `chunkWorker.js`: ES module Web Worker pool (2–4 background threads) building chunks off the main thread with zero-copy `Float32Array` buffer transfers.
  - **4-Tier Nested Power-of-Two LOD**:
    - `LOD0`: `110m` chunks (`5m` voxels), `6×6` around player (`3×3` LOD1 cells) — full detail, shadows, player collision.
    - `LOD1`: `220m` chunks (`20m` voxels), `10×10` (`5×5` LOD2 cells) — skips sub-voxel bridges/ramps, hidden when all 4 LOD0 children are loaded.
    - `LOD2`: `440m` chunks (`40m` voxels), `10×10` (`5×5` LOD3 cells, ~2.2 km) — `receiveShadow = false`, hidden when all 4 LOD1 children are covered.
    - `LOD3`: `880m` chunks (`80m` voxels), circular radius `10` (~8.8 km radius = 17.6 km diameter) — `receiveShadow = false`, hidden when all 4 LOD2 children are covered.
    - `macroMesh`: 20 km far horizon mesh using `onBeforeCompile` (`uPlayerPos`, `aBaseY`) to stay below bedrock inside 7.8 km and smoothly rise to approximate ridge height beyond 9.2 km.
- `src/player.js` — First-person controller with low-gravity jumping, `Q`/`E` lean-peek, sprint/stamina, Speed Surge buff, flashlight, and substepped mesh collision (swept downward floor raycast + dual-height waist/eye horizontal raycasts + ceiling raycast).
- `src/watcher.js` — **The Arbiter** (floating inverted obsidian pylon + Astral Prism octahedron + 3 gyroscopic rings + Fresnel searchlight cone + continuous angular turning + 3D volumetric LOS).
- `src/towers.js` — 28 climbable Laser Sentinel Towers (shared geometries, 4-sided spiral ramps, spatial collision registration, thin predictive+spread lasers, `G`/LMB disable).
- `src/minimap.js` — Circular North-up Shadow Minimap (`M`), pre-baked `256×256` macro elevation + Arbiter shadow raymarch.
- `src/audio.js` — Procedural Web Audio synthesizer.
- `terrain-lab.html` / `src/lab/*` — Standalone 3D Volumetric Terrain Lab for live SDF experimentation.

## Invariants & Conventions

- **No `R` restart hotkey**: Intentionally omitted to prevent accidental run resets.
- **Original IP only**: Keep all entity names and visuals original (The Arbiter / Astral Prism / Sanctum — no Tolkien/LOTR terminology).
- **Exact LOD nesting**: Always keep `LOD0` (`110m`), `LOD1` (`220m`), and `LOD2` (`440m`) aligned to exact `2×2` parent-child boundaries so coarse chunks never overlap high-detail chunks.
- **Collision matches rendered meshes**: Do not add raw `sampleWorldDensity` collision push-out in `player.js` — pruned thin sheets and erased floating blobs still have raw density `> 0` and would create invisible mid-air walls/floors.
- **GitHub Pages compatibility**: Keep `base: './'` in `vite.config.js` and relative links (`./index.html`) so both root and `/<repo>/` subpath hosting work cleanly.
