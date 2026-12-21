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

- `index.html` / `src/main.js` / `src/style.css` — Entry point, `THREE.WebGPURenderer` (`three/webgpu` + `three/tsl`), cosmic nebula sky dome, starfield, Neutron Star Pulsar (TSL accretion disk + polar jets), staged async boot (`bootGame`), HUD, save/load (`localStorage` key `outkarst_save_v4`), and main loop.
- `src/gpuTerrain.js` / `src/terrainMath.js` / `src/chunkWorker.js` / `src/volumetricWorld.js` — Core 20 km WebGPU 3D volumetric terrain engine:
  - **Bit-exact 32-bit integer hash (`hashU32`)** shared between CPU (`terrainMath.js`) and GPU (`gpuTerrain.js`) so collision, spawn, towers, minimap, and GPU visuals generate the exact same 4-layer karst world.
  - `gpuTerrain.js`: **4-Ring GPU-Resident Clipmap** running WGSL compute passes (2D column prepass → 3D SDF → 2-pass thin-sheet/spike pruner → GPU parallel bedrock grounding → Surface Nets → `drawIndirect` directly into Three.js `StorageBufferAttribute` + `IndirectStorageBufferAttribute`, zero CPU readback):
    - `Ring 0`: `128×124×128` (`5m` isotropic voxels, `castShadow + receiveShadow`) — exact `5m` lattice match to CPU collision.
    - `Ring 1`: `128×56×128` (`15m` voxels, `receiveShadow`, skips Ring 0 hole).
    - `Ring 2`: `128×52×128` (`45m` voxels, skips Ring 1 hole).
    - `Ring 3`: `128×52×128` (`140m` voxels, ~17.8 km diameter, skips Ring 2 hole).
  - `volumetricWorld.js`: Combines `GPUClipmapTerrain`, a TSL `macroMesh` far horizon (`7.8 km -> 9.2 km` fade), and a lightweight invisible `3×3` `LOD0` CPU collision proxy (2 Web Workers running `collisionOnly = true`).
- `src/player.js` — First-person controller with low-gravity jumping, `Q`/`E` lean-peek, sprint/stamina, Speed Surge buff, flashlight, and substepped mesh collision (swept downward floor raycast + dual-height waist/eye horizontal raycasts + ceiling raycast).
- `src/watcher.js` — **The Arbiter** (floating inverted obsidian pylon + Astral Prism octahedron + 3 gyroscopic rings + TSL Fresnel searchlight cone + continuous angular turning + 3D volumetric LOS).
- `src/towers.js` — 28 climbable Laser Sentinel Towers (shared geometries, 4-sided spiral ramps, spatial collision registration, thin predictive+spread lasers, `G`/LMB disable).
- `src/minimap.js` — Circular North-up Shadow Minimap (`M`), pre-baked `256×256` macro elevation + Arbiter shadow raymarch.
- `src/audio.js` — Procedural Web Audio synthesizer.
- `terrain-lab.html` / `webgpu-lab.html` / `src/lab/*` — Standalone 3D Volumetric & WebGPU Compute Terrain Labs.

## Invariants & Conventions

- **No `R` restart hotkey**: Intentionally omitted to prevent accidental run resets.
- **Original IP only**: Keep all entity names and visuals original (The Arbiter / Astral Prism / Sanctum — no Tolkien/LOTR terminology).
- **CPU/GPU bit-exact hash**: Always keep `hashU32` / `hash2` / `hash3` bit-identical between `terrainMath.js` and `gpuTerrain.js` so CPU collision and GPU visuals never diverge.
- **Collision matches rendered meshes**: Do not add raw `sampleWorldDensity` collision push-out in `player.js` — pruned thin sheets and erased floating blobs still have raw density `> 0` and would create invisible mid-air walls/floors.
- **Live WebGPU verification**: After any shader, material, TSL, renderer, or terrain geometry change, do not rely on `npm run build` alone — verify the live page in headless Chrome with Metal WebGPU (`--headless=new --enable-unsafe-webgpu --use-angle=metal` + CDP) to confirm zero console/WGSL errors and inspect a captured screenshot before reporting the fix.
- **GitHub Pages compatibility**: Keep `base: './'` in `vite.config.js` and relative links (`./index.html`) so both root and `/<repo>/` subpath hosting work cleanly.
