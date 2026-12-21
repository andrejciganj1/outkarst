# OUTKARST

A first-person 3D stealth and exploration game built with **Three.js** and **Vite**, set on the alien planet **Outkarst** across a **20 km procedural 3D volumetric continent**.

Traverse towering cliffs, labyrinthine underground wormholes, natural sky-bridges, and open canyons beneath a blazing **Neutron Star Pulsar** while evading **Laser Sentinel Towers** and the sweeping gaze of **The Arbiter** — a colossal Astral Prism suspended above the northern Sanctum.

## Play Online

Once GitHub Pages is enabled for this repository:
- **Main Game**: https://andrejciganj1.github.io/outkarst/
- **3D Volumetric Terrain Lab**: https://andrejciganj1.github.io/outkarst/terrain-lab.html
- **WebGPU Compute Terrain Prototype**: https://andrejciganj1.github.io/outkarst/webgpu-lab.html

## Features

- **20 km Unified 3D Volumetric World**: Naive Surface Nets 3D SDF terrain draped over a ~1 km-relief continental heightfield, featuring interconnected gyroid caves, wormholes, skylight shafts, natural cliff ramps, sky-bridges, and 300m–700m open basins.
- **3-Tier Nested Volumetric LOD + Far Horizon**: Streams `5m` (LOD0), `20m` (LOD1), and `40m` (LOD2) 3D chunks out to ~3.5 km radius, seamlessly handing off to a 20 km continental horizon mesh.
- **The Arbiter**: Colossal inverted obsidian pylon crowned by a rotating Astral Prism and gyroscopic rings at 1.92 km altitude. Its peripheral awareness detects you in the open and continuously turns its searchlight beam toward you.
- **28 Climbable Laser Sentinel Towers**: 1 km engagement range with telegraphed predictive/spread laser fire. Climb each tower's 4-sided exterior spiral ramp and disable its core.
- **Exploration Tools & Pickups**: Low-gravity jumping (`Space` / `Shift+Space`), High-Jump Launch Pads, Speed Surge buffs (> 10 km from the Arbiter), fluorescent green subterranean crystals, flashlight, `Q`/`E` lean-peek, circular shadow minimap, and local Save/Load.
- **Procedural Web Audio**: Synthesized ambient dread drone, wind, heartbeat, Arbiter alert horn, laser charge/discharge, and footsteps — zero external audio assets.

## Controls

| Key | Action |
| --- | --- |
| `W A S D` / Arrows | Move |
| `Mouse` | Look |
| `Shift` | Sprint (hold with `Space` for high-jump) |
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

Open `http://localhost:5173/` for the game, or `http://localhost:5173/terrain-lab.html` for the interactive 3D Terrain Lab.

```bash
npm run build
npm run preview
```

## License

[MIT](./LICENSE)
