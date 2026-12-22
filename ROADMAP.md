# Roadmap

Ordered by value within each section. Remove items when done; add what you find.

## Terrain (main focus)

The terrain is the game's main attribute, so work here comes before the other sections. Changing its shape breaks saves (see `AGENTS.md`); changing materials or light does not.

From the December 2026 review (12 places seen at eye level and from 170m up; 24 squares of 660m modelled for reachability). Its colour, close-up detail and cave light findings are done.

1. **Regions differ in tint, not form.** One recipe of stacked flat slabs covers the whole map; only 1-9% of floor is steep. Give regions their own shapes (spires, deep canyons, arches, dunes) and a few landmarks. Breaks saves: do it as one deliberate change.
2. **Shorten the journey from 20 km to 15 km** (requested). The same amount of work then gives more landmarks, towers and distinct regions per kilometre. Ship it together with item 1 so saves break only once. Positions, region borders, tower placement, the horizon mesh and `WORLD_HALF_Z` all depend on the length.

### Climbing and pits

- Rule: climbing always gets the player out; hooks only make it faster or open shortcuts. Climbing is in (`src/climbing.js`).
- Known, minor: climbing is about 7% faster at 30 fps than at 60 (the stride overshoots by up to a frame); climbing next to a tower ignores the tower's mesh; a save made on a wall loads with the player falling off it, under an overhang with a brief look inside the rock.
- `npm run pits` finds places one can fall into but not climb out of. On foot alone there were 169 in 24 squares of 660m; with climbing a few deep, sheer shafts remain (13 in 3 of the 60 squares of 550m that `npm run pits` samples; `KNOWN_PITS`). **They need an exit built into the terrain** (a climbable crack or ramp). That changes the shape and breaks saves, so do it with the 15 km world, then set `KNOWN_PITS` in `tools/pits.mjs` to 0. Until then the hook stays unlimited as the way out.

### Grappling hook

- Holding W without sprint, hooking *gains* stamina (+0.04/s measured) because the refill runs during the pull. It moves at 32 m/s against 15 m/s sprinting, and can be fired again in mid-air, so it beats every route on foot.
- Reachability model (hook fired from the ground only; ignores body width, so slightly optimistic):

  | Reach | none | 15m | 25m | 35m | 45m | 85m (now) |
  |---|---|---|---|---|---|---|
  | Floor area reachable | 83% | 92% | 98% | 99% | 100% | 100% |
  | Starts that can cross 660m | 98% | 99% | 100% | 100% | 100% | 100% |

- Next: make it a carried item (about 3, more found in the world), 30m reach, fired only from the ground. Wait until the pits have exits.

### Other terrain work

- The 5m steps on some slopes still show as rows of small self-shadows from high up (x=3761, z=-2000). Shading hides the rest; the steps themselves are in the density field.
- Ring 0 rebuilds (every 80m walked) take about 15-18ms of GPU time and may drop a frame on slower GPUs. Sweeping along X and Z as well as Y would converge in far fewer passes.
- **Collision and drawn terrain can still differ for very large floating rocks.** Each side only sees a limited area when deciding what is anchored, so a rock over ~200m long may be judged differently. The survey finds none today. An exact fix would build collision from the GPU mesh itself.
- `MAX_VERTS_PER_RING` reserves 64MB per ring (256MB in total). Record real vertex counts, then size each ring.

## Bugs and risks

- **Some tower ramps cannot be walked.** Terrain blocks them or their foot hangs in the air. A crude scripted walker reached the top of 18 of 28 towers, 22 when jumping; not reached: t4, t9, t15, t19, t23, t25 (index in `TOWER_LAYOUT`).
- **Line of sight ignores pruning.** The Arbiter and towers test raw density (`raymarchWorldDensity`), which still contains the thin sheets and floating rock removed from the mesh. Invisible rock can therefore hide the player. The march also steps 14m, so it can miss thinner walls. Within collision range, a ray against `ChunkCollider` would match what is drawn.
- **`Ctrl` is a crouch key**, and `Ctrl+W` closes the tab on Windows/Linux. Drop it in favour of `C`, or use the Keyboard Lock API in fullscreen. (Changes controls, so it needs a decision.)
- **Collision build blocks the main thread** for about 1.4s on start, restart and load (`CollisionCache.loadNow`). Restart already happens behind an overlay; moving it to the workers with a short loading state would remove the freeze.

## Performance

- Tower and Arbiter raymarches recompute the full column context at every step. Reuse it, or skip empty space with the ceiling height. Measure first: `arbiter` is the most expensive scene in `npm run verify`.

## Dependencies

- **three 0.170 -> current.** Would bring the bloom fix noted in `AGENTS.md`. The terrain uses backend internals (`createStorageAttribute`, `backend.get(attr).buffer`), so upgrade alone and rely on `npm run verify`.
- **Vite 6 -> current.** Small and independent of the above.

## Gameplay and polish

- Settings: mouse sensitivity, invert Y, volume, field of view. None exist today.
- Goals between the start and the Sanctum: 20 km currently has towers and buffs but few reasons to explore.
- Gamepad support.

## Code

- `src/lab/*` holds separate copies of the terrain and mesher. Decide whether the labs are still useful; if so, share `terrainMath.js`.
- `main.js` still mixes HUD, saves, input and the loop. Split out the HUD or saves when next working on them.
