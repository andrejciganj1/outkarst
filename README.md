# OUTKARST

A first-person 3D stealth and exploration game built with **Three.js** and **Vite**, set on the alien planet **Outkarst** across a **15 km procedural 3D volumetric continent**.

Traverse towering cliffs, labyrinthine underground wormholes, natural sky-bridges, and open canyons beneath a blazing **Neutron Star Pulsar** while evading **Laser Sentinel Towers** and the sweeping gaze of **The Arbiter** — a colossal Astral Prism suspended above the northern Sanctum.

## Play Online

- **Main Game**: https://andrejciganj1.github.io/outkarst/
- **3D Volumetric Terrain Lab**: https://andrejciganj1.github.io/outkarst/terrain-lab.html
- **WebGPU Compute Terrain Prototype**: https://andrejciganj1.github.io/outkarst/webgpu-lab.html

## Features

- **15 km Volumetric World**: Six regions, each with its own shapes and landmark: stepped shelves, winding canyons, tall spires, arches and halls, sand dunes, and the crater around the Sanctum.
- **WebGPU 5-Ring GPU-Resident Clipmap**: Runs WGSL compute passes (2D column prepass, 3D SDF, thin-sheet pruner, parallel bedrock grounding, and Naive Surface Nets) directly into `StorageBufferAttribute` + `drawIndirect` (zero CPU readback), rendering real 3D volumetric terrain out to **~17.8 km diameter** (`5m / 10m / 25m / 60m / 140m` nested rings) with TSL procedural rock micro-detail and a seamless 15 km continental horizon mesh. Requires a WebGPU-capable browser (Chrome, Edge, or Safari 18+).
- **The Arbiter**: Colossal inverted obsidian pylon crowned by a rotating Astral Prism and gyroscopic rings at 1.92 km altitude. Its peripheral awareness detects you in the open and continuously turns its searchlight beam toward you.
- **22 Climbable Laser Sentinel Towers**: 1 km engagement range with telegraphed predictive/spread laser fire. Climb each tower's 4-sided exterior spiral ramp and disable its core.
- **Exploration Tools & Pickups**: 60m Grappling Hook with vault boost (red canyon rock and sand are too soft for it), Speed Surge buffs (> 10 km from the Arbiter), fluorescent green subterranean crystals, flashlight, `Q`/`E` lean-peek, circular shadow minimap, and local Save/Load.
- **Procedural Web Audio**: Synthesized ambient dread drone, wind, heartbeat, Arbiter alert horn, laser charge/discharge, and footsteps — zero external audio assets.

## Controls

| Key | Action |
| --- | --- |
| `W A S D` / Arrows | Move |
| `Mouse` | Look |
| `Left-Click` (hold) | Grappling Hook (60m); release or `Space` to vault |
| `Shift` | Sprint |
| `C` / `Ctrl` | Crouch |
| `Space` | Jump |
| `Q` / `E` | Lean / Peek left & right |
| `L` / Right-Click | Toggle Flashlight |
| `G` / Left-Click | Disable Laser Tower (at top platform) |
| `M` | Toggle Shadow Minimap |
| `K` | Quick Save (`localStorage`) |
| `F` | Toggle Fullscreen |
| `P` | Save Debug Screenshot with coordinates |
| `Esc` | Pause |

## Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:5173/` for the game, `http://localhost:5173/terrain-lab.html` for the 3D Terrain Lab, or `http://localhost:5173/webgpu-lab.html` for the WebGPU Compute Terrain Lab.

To jump directly to any coordinate for debugging (add `&box=1` for a 1m floor calibration cube), pass URL params matching the `P` screenshot HUD:
`http://localhost:5173/?x=-263.0&y=616.4&z=9709.4&yaw=355&pitch=-16&autostart=1`

```bash
npm run check    # lint, unit tests, production build
npm run verify   # live WebGPU check in headless Chrome, with screenshots
npm run preview  # serve the production build
```

Planned work and known issues: [ROADMAP.md](./ROADMAP.md).

## License

[MIT](./LICENSE)
