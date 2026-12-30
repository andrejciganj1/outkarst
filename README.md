# OUTKARST

A first-person 3D stealth and exploration game built with **Three.js** and **Vite**, set on the alien planet **Outkarst** across a **15 km procedural 3D volumetric continent**.

Traverse stepped shelves, deep canyons, rock spires, giant arches and dunes beneath a blazing **Neutron Star Pulsar** while evading **Laser Sentinel Towers** and the sweeping gaze of **The Arbiter** — a colossal Astral Prism suspended above the northern Sanctum.

## Play Online

- **Main Game**: https://outkarst.gubitakvremena.com/
- **3D Volumetric Terrain Lab**: https://outkarst.gubitakvremena.com/terrain-lab.html
- **WebGPU Compute Terrain Prototype**: https://outkarst.gubitakvremena.com/webgpu-lab.html

Also on GitHub Pages: https://andrejciganj1.github.io/outkarst/

## Features

- **15 km Volumetric World**: Six regions, each with its own shapes and landmark: stepped shelves, winding canyons, tall spires, arches and halls, sand dunes, and the crater around the Sanctum.
- **WebGPU 5-Ring GPU-Resident Clipmap**: Runs WGSL compute passes (2D column prepass, 3D SDF, thin-sheet pruner, parallel bedrock grounding, and Naive Surface Nets) directly into `StorageBufferAttribute` + `drawIndirect` (zero CPU readback), rendering real 3D volumetric terrain out to **~17.8 km diameter** (`5m / 10m / 25m / 60m / 140m` nested rings) with TSL procedural rock micro-detail and a seamless 15 km continental horizon mesh. Requires a WebGPU-capable browser (Chrome, Edge, or Safari 18+).
- **The Arbiter**: A black astral prism 1.92 km up, in a crown of spikes that lean where it looks. Its beam burns the ground. From the start of the map a bank of cloud hides it: you see its glow, its light sweeping through the clouds, and now and then a glimpse. Its peripheral awareness detects you in the open and continuously turns its searchlight beam toward you.
- **36 Climbable Laser Sentinel Towers**: 1 km engagement range with telegraphed laser fire at where you are going: change direction when the beam stops following you. Climb each tower's 4-sided exterior spiral ramp and disable its core.
- **7 Blaster Towers and 5 Missile Towers**, lit in lime. The three heads of a Hydra spit bolts at where you are going: change direction. The shards of a Broken spire shoot out sideways and bend round to you: watch their trails, break their line of sight, or turn when they are close. They explode where they land, which kills within 3m unless rock is in between.
- **4 Beam Towers**: a light gathers between the horns of a Fork, then a beam comes down beside you and follows you, a little slower than you walk, until you are behind something. It leaves a glowing line on the ground, which is harmless and fades. Keep moving, and do not turn back into it.
- **Mana**: You start with a short stamina bar. Three mana are hidden in each of the seven kinds of terrain; fourteen give you a full bar. Two unlock climbing and five the grappling hook; until then, hold `B` to go back to your last mana if you are stuck. A pointer shows the nearest one.
- **Exploration Tools & Pickups**: 60m Grappling Hook with vault boost (red canyon rock and sand are too soft for it), Speed Surge buffs (more than 7.6 km from the Arbiter, who sees you from 8.85 km, where the spires begin), glowing crystals (blue near the canyons, green towards the spires), flashlight, circular minimap of the Arbiter's shadows (dark is hidden, amber is exposed, grey is out of his reach), and local Save/Load.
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
| `L` / Right-Click | Toggle Flashlight |
| `E` / Left-Click | Disable a tower (on its deck) |
| `M` | Toggle Shadow Minimap |
| `Q` | Quick Save (`localStorage`) |
| `B` (hold) | Go back to your last mana, until the hook is unlocked |
| `P` | Save Debug Screenshot with coordinates (played locally: into `screenshots/`) |
| `Esc` | Pause |

## Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:5173/` for the game, `http://localhost:5173/tower-studio.html` for the tower studio (small arenas to try out fighting each kind of tower; only in a local copy, not on the public site), `http://localhost:5173/terrain-lab.html` for the 3D Terrain Lab, or `http://localhost:5173/webgpu-lab.html` for the WebGPU Compute Terrain Lab.

To jump directly to any coordinate for debugging (add `&box=1` for a 1m floor calibration cube), pass URL params matching the `P` screenshot HUD:
`http://localhost:5173/?x=120&z=3870&yaw=0&pitch=-8&autostart=1`

```bash
npm run check    # lint, unit tests, production build
npm run verify   # live WebGPU check in headless Chrome, with screenshots
npm run preview  # serve the production build
```

Planned work and known issues: [ROADMAP.md](./ROADMAP.md).

## License

[MIT](./LICENSE)
