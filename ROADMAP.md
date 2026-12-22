# Roadmap

Ordered by value within each section. Remove items when done; add what you find.

## Bugs and risks

- **Line of sight ignores pruning.** The Arbiter and towers test raw density (`raymarchWorldDensity`), which still contains the thin sheets and floating rock removed from the mesh. Invisible rock can therefore hide the player. The march also steps 14m, so it can miss thinner walls. Within collision range, a ray against `ChunkCollider` would match what is drawn.
- **`Ctrl` is a crouch key**, and `Ctrl+W` closes the tab on Windows/Linux. Drop it in favour of `C`, or use the Keyboard Lock API in fullscreen. (Changes controls, so it needs a decision.)
- **Collision build blocks the main thread** for about 0.8-1.1s on start, restart and load (`CollisionCache.loadNow`). Restart already happens behind an overlay; moving it to the workers with a short loading state would remove the freeze.

## Performance

- Tower and Arbiter raymarches recompute the full column context at every step. Reuse it, or skip empty space with the ceiling height. Measure first: `arbiter` is the most expensive scene in `npm run verify`.
- `MAX_VERTS_PER_RING` reserves 64MB per ring (256MB in total). Record real vertex counts, then size each ring.

## Dependencies

- **three 0.170 -> current.** Would bring the bloom fix noted in `AGENTS.md`. The terrain uses backend internals (`createStorageAttribute`, `backend.get(attr).buffer`), so upgrade alone and rely on `npm run verify`.
- **Vite 6 -> current.** Small and independent of the above.

## Gameplay and polish

- Settings: mouse sensitivity, invert Y, volume, field of view. None exist today.
- The terrain is very dark in caves and canyons without the flashlight (see the `canyon` screenshot); check on several displays.
- Goals between the start and the Sanctum: 20 km currently has towers and buffs but few reasons to explore.
- Gamepad support.

## Code

- `src/lab/*` holds separate copies of the terrain and mesher. Decide whether the labs are still useful; if so, share `terrainMath.js`.
- `main.js` still mixes HUD, saves, input and the loop. Split out the HUD or saves when next working on them.
