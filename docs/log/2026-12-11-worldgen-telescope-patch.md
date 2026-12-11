# 2026-12-11: worldgen-telescope-patch (#4930, idea G4, design 54)

Tool: Claude Code (Fable 5.2), project thread "Build the arch telescope".

## What was built

`packages/worldgen/src/telescope/`: `telescopePatch(ctx, centre, widthM, timeS)` returns a
128 by 128 `TelescopePatch`: height, cover class, water kind, cloud and albedo. Also
`telescopePatchLayout`, `telescopeTexelPos`, `telescopeIndexAt`, `clearTelescopeCache`, the
cover ids (`TELESCOPE_COVER`), the flag name (`TELESCOPE_FLAG`, `arch-telescope`), a worker
job (`telescope/job.ts`, kind `genTelescopePatch`, found by the worker's glob) and a workbench
page (`/wb/worldgen/telescope.html`, five places, four layers).

## How it works, and why

- **Patches snap to the terrain tile grid.** The step is a power of two and the patch is a
  block of 2 by 2 terrain tiles' worth of texels round the tile corner nearest the aim. The
  asked square always sits inside it, 32 to 64 texels wide. Two things follow: close in, a
  texel of the patch *is* a terrain tile sample, so what the telescope shows is the ground
  you find on arrival; and a small change of aim gives the same patch again, so a gaze that
  drifts costs nothing.
- **Close in (texels up to 64 m, `TELESCOPE_FINE_MAX_LEVEL` 6)** the patch is cut from four
  `generateTile` results: carved heights, materials and water kinds. This works for the
  cylinder worlds too, through their own tile generators.
- **Further out** a river is thinner than a texel and coarse tiles cost 5 to 40 ms each
  (measured: the river carve dominates), so the patch samples the uncarved terrain function
  at the octaves the texel size can show, and marks sea only. `carved` says which.
- **Climate, province colour and cloud** are read at every 16th texel, on nodes fixed to
  the world, and blended between. Overlapping patches therefore agree texel for texel.
- **Cover classes**: sea, lake, river, sand, dryland, grass, woodland, rock, snow, foundation,
  other, off the ring. Dryland and woodland are grass country where the climate's wetness
  is below 0.2 or above 0.6. It is not the plant layer: plants live in the ecology grid in
  the sim worker, which a pure worldgen function cannot read.
- **Albedo** is made as `sampleCoarse` makes it (material colour shifted by the province),
  so the eyepiece can join the patch to the arch without a colour step.
- **Time**: only cloud reads `timeS`. Callers pass the ring's own time (`ringTimeS`), never
  a previewed clock. Terrain is cached for the last 8 places and 16 tiles; cloud is made
  anew each call (81 weather samples).

## Tests (14, `src/telescope/telescope-patch.test.ts`)

Height against the terrain function at 60 random points on five ring classes (bit for bit
at level 0, within `omittedOctaveBound` above it), 60 more far out against `baseHeightAt`,
cylinder worlds, determinism (cached, uncached, fresh context), overlap along s and along u
(no seams: heights, cover, water, cloud, albedo), the wrap at s = 0, water and off-ring
marking, cloud changing with time and nothing else, the texel lookup, the job, the budget.

## Measurements

Node, cloud container, `measureBudget` normalised, one patch, budget 6 ms:

| Case | ms |
| --- | --- |
| great, 2 km asked, new place each call | 4.6 |
| small, 2 km asked, new place each call | 9.8 |
| orbital, 150 m asked, new place each call | 5.9 |
| tuned, 500 km asked (terrain function) | 4.7 |
| great, 40,000 km asked (terrain function) | 5.2 |
| small or great, 2 km, next block along a gaze | 0.2 |

**The budget is met except for a first look at a new province on a small ring** (about
10 ms). There the cost is the first tile in a province growing that province's rivers (four
tiles cost about 9 ms cold and 3 ms warm). A patch next to one already made costs 0.2 ms.
First patch in a fresh browser page took 10 to 60 ms (cold code). The `heavensRiver`
topopolis tile generator takes 13 to 22 ms a tile, so a patch there costs about 60 ms: that
is the generator's own cost (tile budget is 4 ms), reported as found issue #5111.

## Departures from the task file

- The job's types are local (`TelescopePatchJob`, `TelescopePatchResult`), not in
  `@arcward/core`'s `GenJob`. The worker serves any registered kind at run time; naming it in
  core is an additive `contract` change for whoever wants type-checked dispatch.
- Outside `owns`: the workbench page and its card (`packages/worldgen/workbench/`), the
  generated `src/index.ts` line, this log and the "As built" note in design 54.
- "Plants" in the cover is climate wetness, as said above.

## Left unfinished

- Real plant cover and other players' fires in the patch (AT2) need the ecology grid and
  shared worlds.
- The small-ring cold-province cost.

## Check

- First full `pnpm check` failed on a repo rule: `**` is not allowed in worldgen (not the
  same on every engine). Replaced by `telescopeStepM` (a loop of doublings).
- Second full `pnpm check` (with `main` merged): everything passed except one collector test,
  `rate-limit.worker.test.ts`, which is load-sensitive and unrelated (found issue #5110). The
  collector suite passed alone straight after (44 files, 330 tests).
