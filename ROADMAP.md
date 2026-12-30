# Roadmap

Ordered by value within each section. Remove items when done; add what you find.

## Terrain (main focus)

The terrain is the game's main attribute, so work here comes before the other sections. Changing its shape breaks saves (see `AGENTS.md`); changing materials or light does not.

From the December 2026 review (12 places seen at eye level and from 170m up; 24 squares of 660m modelled for reachability). Its colour, close-up detail and cave light findings are done.

1. **Regions have their own shapes: done** (shelves, canyons, caves, spires, arches, dunes, crater), each with a landmark. The old recipe of stacked slabs is gone.
2. **15 km world: built and released**, see `docs/WORLD-15KM.md`. Still open are the last pits and a playtest from start to Sanctum.
3. **Mana needs a playtest.** The last run to the Sanctum was measured with a full stamina bar, so it is harder with fewer than 14 mana. Not measured yet: how much. On foot (before 2 mana) about 4% of the reachable ground in the shelves has no way out; holding `B` is the exit.

### Climbing and pits

- Rule: climbing always gets the player out; hooks only make it faster or open shortcuts. Climbing is in (`src/climbing.js`).
- Known, minor: climbing is about 7% faster at 30 fps than at 60 (the stride overshoots by up to a frame); climbing next to a tower ignores the tower's mesh; a save made on a wall loads with the player falling off it, under an overhang with a brief look inside the rock.
- `npm run pits` finds places one can fall into but not climb out of. On foot alone there were 169 in 24 squares of 660m; with climbing a few deep, sheer shafts remain (26 in 2 of the 60 squares of 550m that `npm run pits` samples; `KNOWN_PITS`; none in the shelves or in pure canyon rock; those left are far from the route, near x 4000 z -320 and x -3210 z 1020). A spiral ramp inside the shafts was tried and did not lower the count. **They need an exit built into the terrain** (a climbable crack or ramp). That changes the shape and breaks saves, so do it with the remaining regions of the 15 km world, then set `KNOWN_PITS` in `tools/pits.mjs` to 0. Until then the hook stays unlimited as the way out.

### Grappling hook

- Each region has its own way to move: the hook breaks out of canyon rock and sand (`softGround`), so canyons are climbed; in the spires it links most pillars (60m reach). It costs stamina now. It moves at 32 m/s against 15 m/s sprinting, and can be fired again in mid-air, so it beats every route on foot.
- Reachability model (hook fired from the ground only; ignores body width, so slightly optimistic):

  | Reach | none | 15m | 25m | 35m | 45m | 85m (before) |
  |---|---|---|---|---|---|---|
  | Floor area reachable | 83% | 92% | 98% | 99% | 100% | 100% |
  | Starts that can cross 660m | 98% | 99% | 100% | 100% | 100% | 100% |

- Instead of a carried item, rock decides where it works. It holds in the shelves. A region where it fails must have no pits (`npm run pits -- --from --to`).

### Other terrain work

- The 5m steps on some slopes still show as rows of small self-shadows from high up (x=3761, z=-2000). Shading hides the rest; the steps themselves are in the density field.
- Ring rebuilds are spread over several frames. Their cost was only measured on a busy machine; measure again on a quiet one, and on a slower GPU.
- **Collision and drawn terrain can still differ for very large floating rocks.** Each side only sees a limited area when deciding what is anchored, so a rock over ~200m long may be judged differently. The survey finds none today. An exact fix would build collision from the GPU mesh itself.

## Done, waiting for a full playtest

- Laser towers aim exactly at where the player will be when the shot goes off; before, a random offset made about half the shots at someone standing still miss. Balanced only by simulation, one tower at a time: judge the crater, where many towers shoot at once and which was tuned to the old aim.
- Hydra blaster towers and Broken spire missile towers. Balanced only by simulation: sprinting while changing direction every second dodges nearly all bolts; shards shoot out sideways and bend round to the player; they always hit someone who stands still 200m away or more, and miss after a turn within 45m. Shards explode where they land (3m; rock protects). Closer than about 120m, walking is often too slow. The sounds were never judged by ear. None stand in the crater, whose last run is tuned to its laser towers.
- Fork beam towers (four, in open ground: shelves, canyons, arches, dunes). Balanced only by simulation on a plain: standing still is death about 3 seconds after the beam comes down, walking steadily in any direction is safe, turning back into it is not, and crouching or climbing in the open is too slow. Its sounds were never judged by ear.
- Caves between the canyons and the spires, land that rises away from the Arbiter. The Arbiter sees the player from where the spires begin; the canyons and caves before them are safe from him, not from the towers. No pits in the caves (`npm run pits`); the 26 known ones elsewhere are unchanged. Nobody has walked all the way through them yet.
- Falling: wind, a wider and shaking view, and dust streaks that build with speed (`src/airRush.js`).
- Hard landings with a limp, new Speed Surges, smoother terrain colours, tower eyes 10m above the deck (they see slightly further over low cover). The new sounds were never judged by ear.
- Cards that explain climbing and the hook when mana unlocks them, and the first mana, the Arbiter and laser towers when they first matter, and a message when the hook slips in soft ground.
- Shadow maps are cached (about 40% less GPU time in the highlands) and the resolution drops when frames are slow. Rings 1 to 4 are drawn in sectors, and those out of view are skipped (`src/sectors.js`; 30% to 65% fewer vertices per frame in three places). Frame times were not measured on a real GPU.
- For weak graphics cards: hidden rock is no longer shaded, the GPU is timed while loading to choose the first resolution, and there is a lower step without the glow (`src/quality.js`, `src/sectors.js`). No slower on a busy M1 Pro; never tried on a weak or non-Apple GPU.
- Cloud between the start and the Arbiter (`src/veil.js`). Built on a software GPU only: judge its movement and frame cost on a real one.
- Sharper picture on high-resolution screens when the GPU has time to spare (`src/quality.js`). Tested with made-up frame times only: watch for a short hitch when it switches.
- Haze, mist, tower lights and filmic contrast for a sense of scale; railings gone; 36 towers, denser towards the Arbiter; a new Arbiter with a readable gaze, burning ground and sound.
- Open question: should the burning ground hurt? Today only the beam does.

## Bugs and risks

- **Line of sight far from the player ignores pruning.** Within about 110m, `rockBetween` (`src/collision.js`) asks the collision mesh, so what is drawn is what hides you. Further away the Arbiter and towers still test raw density, which contains thin sheets and floating rock removed from the mesh (wrong at about 1 place in 100, was 5).
- **`Ctrl` is a crouch key**, and `Ctrl+W` closes the tab on Windows/Linux. Drop it in favour of `C`, or use the Keyboard Lock API in fullscreen. (Changes controls, so it needs a decision.)
- **Collision build blocks the main thread** at the start, and on a restart or load clicked within about 2s of the menu opening. After that the ground is ready (`CollisionCache.prepare`). The rings are still rebuilt all at once on a jump; what that costs was not measured on a real GPU.

## Performance

- **Draw distance** (measured December 2026): land is already drawn to the edge of the map; it is coarse beyond 2 km (60m voxels) and 4.8 km (140m), and flat ground hides much of it. About 850 thousand triangles in all, 500 thousand of them in the two outer rings. Voxels of 50m and 94m (192 per side) would bring those to over 900 thousand, and the outermost then hits its `maxVerts` of 1.8 million.
- Tower and Arbiter raymarches recompute the full column context at every step. Reuse it, or skip empty space with the ceiling height. Measure first: `arbiter` is the most expensive scene in `npm run verify`.

## Dependencies

- **three 0.170 -> current.** Would bring the bloom fix noted in `AGENTS.md`. The terrain uses backend internals (`createStorageAttribute`, `backend.get(attr).buffer`), so upgrade alone and rely on `npm run verify`.
- **Vite 6 -> current.** Small and independent of the above.

## Gameplay and polish

- Settings: mouse sensitivity, invert Y, volume, field of view. None exist today.
- **Idea, not decided:** the ground visibly melts where the Arbiter looks when it gets angry, with an angry roar. For show only: really carving the rock would have to stay in step with collision and saves.
- Cave light reaches the terrain and what the player holds (`src/toolLight.js`), nothing else: mana does not light the rock around it. Crystals also look paler than the light they give.
- Goals between the start and the Sanctum: the world currently has towers and buffs but few reasons to explore.
- Gamepad support.

## Code

- `src/lab/*` holds separate copies of the terrain and mesher. Decide whether the labs are still useful; if so, share `terrainMath.js`.
- `main.js` still mixes HUD, saves, input and the loop. Split out the HUD or saves when next working on them.
