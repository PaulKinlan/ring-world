# 2026-12-11 render-planted-groves-world (#5133)

Tool: Claude Code (Opus 5.5), project thread "Draw planted groves in the world".

## What I did

Planted groves' trees now stand in the world with `?flags=seed-carrying` (still off by
default). The arch part of the task waits for Paul's answer on how a grove shows on the arch
(question `docs/questions/2026-12-11-groves-on-the-arch.md`), so this pull request says
`Refs #5133`.

- **Page**, `apps/web/src/seed-carrying/boot.ts` (the task's step 2 allows the change here):
  sends `setPlantings` with only the four record fields after every change, when the panel's
  look-ahead changes, and once an hour of ring time. The time is ring time plus the look-ahead
  (never the Time panel's previewed clock), so "Show groves as they will be" shows the grove
  grown in the world as well as in the list. Stopping seed carrying sends an empty list. A ring
  with no plantings sends nothing.
- **Render worker**, `packages/render/src/groves/`: `GroveStore` keeps the latest list per ring
  and diffs it (added, removed, edited; every grove when the time moves). `groveTileKeys` turns
  plantings into the 256 m plant tiles they can reach (centre ± `GROVE_REACH_M` = 96 m, so 1 to
  4 tiles, wrapped at the seam). `withGroveJobs` wraps the trees pass's job client: a
  `genPlants` job for a tile a grove reaches becomes `genGrovePlants` with only those plantings;
  every other job passes through, so with no plantings the requests are exactly as before.
- **Worldgen**, `packages/worldgen/src/groves/job.ts`: the `genGrovePlants` handler is
  `withGrovePlants(placePlants(ctx, key), grovePlants(ctx, plantings, key, timeS))`.
- **Trees**, `packages/render/src/trees/residency.ts` and `pass.ts`: `refreshTiles(ringKey,
  keys)` marks resident tiles stale; they are asked for again nearest-first and keep drawing
  their old plants until the new tile uploads into the same slot. In-flight requests for those
  tiles are cancelled and sent again. The pass subscribes to the store while it has a device.
- `packages/render/src/worker.ts`: routes `setPlantings` to the store (coalesced if it arrives
  before the device).

## Why the plan changed

The task file had the render worker run `withGrovePlants` on `genPlants` results. Render may not
import `@arcward/worldgen` (package layers in `packages/render/AGENTS.md`), and the overlay
needs a `RingContext`. So the render worker keeps only the list and decides which tiles to ask
for, and the worldgen worker lays the groves over the wild plants. That needed one more
additive contract item, `genGrovePlants` and `GROVE_REACH_M`, merged with #5136.

## Tests

- `packages/render/src/groves/groves.test.ts` (node): a grove in a tile's middle touches only
  that tile; near a corner the four round it; across the seam both sides; reach is exact at
  96 m; store diffing; 256 cap and malformed records dropped; job rewrite carries only the
  plantings that reach the tile and leaves other rings and jobs alone; after removing the last
  planting the plain `genPlants` job comes back (so the tile is the wild one byte for byte);
  residency refetches only the changed tile, keeps drawing it, re-uploads into the same slot,
  then settles.
- `packages/worldgen/src/groves/job.test.ts`: handler output equals the overlay; no planting or a
  future planting gives the wild tile byte for byte; `GROVE_REACH_M === GROVE_MAX_RADIUS_M`.
- `apps/web/src/seed-carrying/boot.browser.test.ts`: nothing sent with no plantings; sent on
  plant with four fields and ring time; not re-sent in the same hour; re-sent an hour later; the
  look-ahead adds its days; stopping sends an empty list.

## Frame cost

With no plantings nothing new runs per frame: the job wrapper is one `kind` check and a map
lookup per plant tile request, and the residency's stale check is skipped while the set is
empty. With groves, each change refetches at most 4 tiles a grove (0.3 ms each in worldgen, off
the render thread). The 200-tree real-GPU number is left for Paul (`needs-gpu-check`).

## Screenshots

`2026-12-11-render-planted-groves-world/now-week-month-season-removed.jpg`: one camera,
standing where the grove was planted on amber-hollow (`/r/amber-hollow/basne-gen/40.723,435.747`,
`q=low`), with the Seeds panel's look-ahead at now, a week, a month and a season, then after
removing the planting. Software WebGPU in a container, so only what appears is meaningful, not
the look. "Now" and "removed" are the same picture (the wild tile comes back exactly); a week,
a month and a season each add grove trees round the camera. Taken with `shoot.cjs` in the same
folder against `pnpm dev`. Full-size PNGs in project files `planted-groves/`.

Observation for a real-GPU look: one near trunk is in the week and season pictures but not the
month one. `withGrovePlants` caps a tile at `PLANT_TILE_CAP` and interleaves wild and grove
plants by share, so which plants make the cut can change as a grove grows (worldgen #4939
behaviour, not this task's code). Worth checking that a grown tree never vanishes.

Camera placement by world link did not give a stand-back view in my tries (a link 0.09 off
along the ring put the camera over the sea about 1 km away), so the pictures are from inside
the grove.

## Left unfinished

- The arch (overview) patches: waits for Paul's choice.
- Real-GPU frame cost of a 200-tree grove at 1080p.
