# The 15 km world

Status: all seven regions are built (the caves were added later, on branch `caves-and-bowl`, together with land that rises 700m from the Arbiter to the start). Length, canyons, spires, arches and the rule that the hook fails in canyon rock have been played and liked; dunes, crater and shelves wait for a playtest. About 44% of the sand is hidden from the Arbiter at their start and 16% at their end; inside the crater about 11% is, under table rocks. All 36 tower ramps can be walked (`tests/towers.test.mjs`). Next: the last pits, full checks and a playtest from start to Sanctum. Ships as one change, because it breaks saves.

## Today, measured

Eight bands along the route, 8 squares of 220m each. Shares are of all rock surface, caves included.

| Band (z) | Flat | Slope | Steep | Overhang | Relief in 220m |
|---|---|---|---|---|---|
| 10400 to 8000 | 33% | 12% | 27% | 28% | 216m |
| 8000 to 5600 | 28% | 15% | 24% | 33% | 346m |
| 5600 to 3200 | 26% | 13% | 30% | 31% | 262m |
| 3200 to 800 | 29% | 14% | 24% | 33% | 205m |
| 800 to -1600 | 38% | 14% | 18% | 30% | 258m |
| -1600 to -4000 | 29% | 13% | 26% | 33% | 254m |
| -4000 to -6400 | 38% | 13% | 19% | 31% | 123m |
| -6400 to -8800 | 57% | 14% | 10% | 19% | 113m |

The first 14 km are one mix of shapes. Only the last 5 km differ, by getting flatter.

## Layout

Start at z 7500, Sanctum at z -7500. Borders wander and blend over several hundred metres, as the colours do now.

| km from start | Region | Shape | How it plays | Landmark |
|---|---|---|---|---|
| 0 to 2.5 | Shelves | Level steps of rock with 20m walls, undercut or ramped, and loose stacks of slabs | Learn climbing and hiding | A slab 390m long leaning over the first valley, at x -150, z 7075; its top can be walked |
| 2.5 to 4.6 | Canyons | Flat plateaus cut by deep, narrow, winding canyons | Rim: fast but seen. Bottom: hidden but slow | One canyon far deeper than the rest, crossed by a natural bridge |
| 4.6 to 6.1 | Caves | A limestone plateau with a two-storey labyrinth inside, sinkholes, and open courts with stepped walls | Inside: safe but easy to get lost. On top: fast and open | The great hall, about 110m high, open to the sky, at x 150, z 2200 |
| 6.1 to 8 | Spires | Separate rock pillars, 40-90m wide, on a low floor | Dash from pillar to pillar; climb one to scout | The giant: a stepped spire about 510m tall at x 180, z 800, climbable to the top |
| 8 to 10.5 | Arches | Large arches, windows and open caverns | Mostly sheltered from the Arbiter, dark, easy to lose your way | A giant arch about 240m high at x 180, z -1750, over the route |
| 10.5 to 13 | Dunes | Long smooth ridges, few rock islands | Almost no climbing; time the Arbiter's gaze, use the lee sides | A half-buried ring of rock, 150m in radius, at x 180, z -4150 |
| 13 to 15 | Crater | Terraces down to the Sanctum behind a broken rim wall | Find a gap or climb the rim, then the final descent | The rim itself, 1450m from the Sanctum, with seven gaps |

The final run is meant to be barely winnable. The last cover is three table rocks 315m out (`CRATER.COVERS`), then open ground up to the pylons. Simulated with the real player and Arbiter code: hooking along the ground with 0.4s to aim wins 27% from those rocks, 0.8s wins 1%, and running never wins. Moving the rocks 15m closer gives about 46%, 15m further about 4%. That is with the crater's towers switched off. With all of them firing it is 6%; switching off t36, t41, t27 and t40, in that order, gives 12, 20, 25 and 28%. So the player climbs towers first, or gambles (the simulated player does not dodge).

## Other content

- Towers: 36, denser towards the Arbiter (6 in the first 5 km, 9 in and around the crater), placed per region where the whole ramp is walkable. Replaces the six that cannot be walked.
- Pits: shafts get a climbable side built into their shape. `KNOWN_PITS` goes to 0, checked on more squares than the default 60.
- Hook: 60m, and the rock decides where it holds. It breaks out of canyon rock and sand, so canyons are climbed and dunes walked; the spires and arches hold it. Replaces the idea of a limited item.

## Limits to design within

- Voxels are 5m and the pruner removes single-voxel rock: nothing thinner than about 15m.
- Local relief must fit the 615m grid height. Anything taller has to come from `getMacroElevation`.
- Every shape exists twice (`terrainMath.js`, `gpuTerrain.js`) and must match. `estimateApproxSurfaceY` and the horizon mesh must follow too. The minimap shows only the large landforms (`getMacroElevation`), not the shapes of a region.
- Blends cost the most, since two recipes run there. Measure frame cost per region.

## Order of work

All on one branch, merged only when complete.

1. Length, region weights shared by CPU and GPU, `SAVE_KEY` v5, new golden hash.
2. Canyons, as the trial region. **Playtest before going on.**
3. Spires, Arches, Dunes, Crater, Shelves, each with screenshots, survey and pit search.
4. Landmarks, towers, pit exits, buffs and crystals.
5. Full checks, playtest from start to Sanctum, review, merge.
