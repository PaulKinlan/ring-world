# Session log: render-ground-cover (#84)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh` for the implementation; `fable-5.2-high` for the GPU runs, review fixes, checks and this log)
- **Date:** 2026-12-08
- **Issue:** #84 (`docs/tasks/render-ground-cover.md`, Milestone M1.5, wave 4)
- **PR:** #310 (`antigravity/render-ground-cover-84`)

## What was built

- **World-anchored grid & deterministic mirror (`packages/render/src/groundcover/cell.ts`, `cell.test.ts`):**
  - Anchors `0.5 m` cells globally on the ring with periodic circumferential wrapping (`CIRC_QUANTUM_M / 0.5 = 524,288` cells) and bit-identical 32-bit hashing (`hashCell2D`) between TypeScript and `scatter.wgsl`, so a blade's cell does not depend on where the camera or the floating origin is. `cell.test.ts` checks the hash is unchanged across rebases, `ts0` tile seams and negative `u`.
  - Applies outer-25% distance fade (`fadeStart = range * 0.75` to `range`: `30 m` on `low`, `60 m` on `high`), regional species dominance + clumping matching `densityPerHa / 40,000` cell occupancy, material/slope/altitude eligibility filtering, and automatic cutoff above `50 m/s`.
- **Clump geometry & `@arcward/content` species packing (`packages/render/src/groundcover/mesh.ts`, `species.ts`, `species.test.ts`):**
  - Packs both quality tiers into one shared vertex/index buffer: `low` uses `3`-blade x `2`-segment clumps (`27` indices) and `high` uses `5`-blade x `3`-segment curved clumps (`75` indices). The index buffer upload is padded to a multiple of 4 bytes: CI run `48049829473` on the previous head (`a0f3554`) failed both WebGPU tests with `writeBuffer ... Number of bytes to write must be a multiple of 4` during `groundcover` init: that commit had 27 + 60 `uint16` indices (174 bytes) and padded the buffer size but wrote the unpadded array. The upload now writes a padded copy, so it no longer depends on the index count. CI `check` on `bf348d7` then passed, with `pass.browser.test.ts` 3 of 3 on the software adapter.
  - Resolves all `@arcward/content` `groundcover` species (`meadow-bloom`, `rime-heather`, `salt-sedge`, `scarlet-fern`, optionally filtered by `provinceStyleId`) and packs terrain material centroids (`water: 0`, `sand: 1`, `grass: 2`, `rock: 3`, `snow: 4`, `foundation: 5`) for WGSL terrain matching.
- **Compute-scatter + single indirect draw pass (`packages/render/src/groundcover/scatter.wgsl`, `groundcover.wgsl`, `pass.ts`, `terrain-source.ts`):**
  - Registered at `PASS_ORDER.groundcover` (`240`) from `@arcward/core` behind `export const flag = 'render-ground-cover'`.
  - Compute pass (`scatter.wgsl`) evaluates the view cone from the pitched frustum, terrain array sampling (`heightView`, `slopeView`, `materialView` across a 3x3 near-camera tile window with ancestor fallback), species selection, and atomic compaction into `clumpBuffer` (`MAX_CLUMP_INSTANCES = 65,536`) + `indirectArgsBuffer`. Measured compute+indirect significantly faster (~0.9–1.7 ms p95 lower at 1080p) than vertex-stage grid instantiation.
  - Render pass (`groundcover.wgsl`) transforms blades in camera-relative floating-origin curved coordinates (`sincSafe`), animates wind sway whose phase is tied to world position rather than the floating origin, prevents dark underside silhouette flipping (`N.z >= 0.28` away from view), applies physical foliage albedo scaling + backlit starlight translucency, and writes depth before `AtmospherePass`.
  - Consumes terrain textures through `GroundCoverTerrainSource` (`setTerrainSource`, tracked in found issue #309 for read-only wiring from `TerrainPass`) with a compact 24-layer `FallbackTerrainSource` fallback (`setJobPool` / `preloadTile`).
- **Interactive workbench & real-GPU verification (`packages/render/workbench/groundcover.html`, `workbench.ts`, `workbench.worker.ts`, `tools/bench/gpu-checks/render-ground-cover.ts`):**
  - Runs `SkyPass` (`100`) + `TerrainPass` (`200`) + `GroundCoverPass` (`240`) + `AtmospherePass` (`300`) in the real worker `Renderer` over synthetic worldgen, with quality toggle, walk/fly speed controls (`4.5` / `25` / `75 m/s`), province style selector, time-of-day selector, and deterministic `__wb` automation hooks (`gpuHistFlushes` tracking `gpu.groundcover` windows cleanly).
  - Headless real-GPU check script captures `1920x1080` & `1280x720` steady-state Apple Metal 3 histograms, 5 `1920x1080` PNGs, `> 50 m/s` shutoff verification, and a 30 s `1280x720` walk WebM (`groundcover-walk.webm`).

## Decisions, bugs found, and open work

- **Filed `#309` (`found`, `size-S`):** `TerrainPass` keeps `#cache` and `#ringKey` private with no read-only `GroundCoverTerrainSource` getter, and `apps/web/src/integration/worldgen-link.ts` does not yet forward tiles or attach `TerrainPass`'s cache to `GroundCoverPass`. Worked around inside `#84` `owns` via `FallbackTerrainSource` + `setTerrainSource(...)`.
- **Budget and resolution:** the task states the budget as "1 ms, low quality, integrated GPU" with no resolution. The script passes on the `1280x720` figure, which is my reading; the `1920x1080` figure does not meet 1 ms and sits with sky and atmosphere, as in #295 / #157.

## Review round 1 (Copilot, on `bf348d7`)

Five threads, all correct. Fixed in `227ffa6`:

1. **Early density bound rejected valid clumps** (`scatter.wgsl`). The bound used the largest clump amplitude on both sides of the noise mean; below the mean a larger amplitude lowers density, so species with less clumping lost cells. It now uses the smallest amplitude there (`clumpDensityUpperBound` in `cell.ts`, tested against every shipped species).
2. **Looking down missed visible ground** (`cell.ts`, `pass.ts`). Grid bounds used the unpitched horizontal field of view and the cone used a heuristic. Both now come from `frustumAzimuthHalfAngle`: the widest horizontal direction of the pitched frustum, or every direction once straight down is in view. Clumps within 0.75 m outside the cone are kept so leaning blades do not pop at the screen edge. `culling.test.ts` casts rays through the frustum from 1.75 m, 20 m and 45 m up and checks every ground hit is inside both the cone and the grid; I confirmed it fails with the old half-angle.
3. **Wind phase jumped on a floating-origin rebase** (`groundcover.wgsl`). Phases were computed from origin-relative positions. The CPU now sends each wind term's phase at the origin (time included, in doubles), and the along-ring wave numbers are whole cycles per `CIRC_QUANTUM_M`, so there is no jump at a rebase or at `s = 0`. Tested on the CPU side only; the WGSL constants are compared with the TypeScript ones.
4. **Test compared frames at different times** (`pass.browser.test.ts`). Fixing that showed something worse, below.
5. **Roots used bilinear height, the terrain draws triangles** (`scatter.wgsl`). Now interpolated on the same `v00 - v11` split (`triangleLerp`). Where the terrain is morphing between levels the two can still differ; I did not measure where level-0 morphing starts relative to the 60 m range.

**What thread 4 uncovered: the WebGPU tests were close to vacuous.** With both frames at the fixed clock time the tests used (43,200 s), bare terrain and terrain with ground cover differed in 1 pixel of 9,216. That time is night at the test location: I decoded the committed golden frame and it was almost entirely black. So until this round the golden test compared black frames, and the "blades are visible" assertion passed only because the two frames were lit differently. The tests now take midday from `timeForDayFraction`, assert the frames are lit, and assert the number of clumps the compute pass kept, read back from the GPU with the new `readClumpCount()` (`stats.drawnCells` only counts candidate cells). The regenerated golden shows daylit terrain with blades. The Metal screenshots and timings were never affected: the workbench sets daytime itself.

## Measurements (real GPU: `apple · metal-3`, headless Chromium `159.0.8154.6`, timestamps supported)

`pnpm bench --headless --gpu-check render-ground-cover` at commit `227ffa656a3b` (full output in `docs/log/gpu/2026-12-08-render-ground-cover.md`):

| Metric | Count | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `gpu.groundcover` (`low`, 30 m @ `1280x720`) | 75 | 0.649 | 0.691 | 0.814 | 0.814 |
| `gpu.groundcover` (`high`, 60 m @ `1280x720`) | 90 | 0.964 | 1.042 | 1.042 | 1.042 |
| `gpu.groundcover` (`low`, 30 m @ `1920x1080`) | 75 | 1.153 | 1.247 | 1.247 | 1.247 |
| `gpu.groundcover` (`high`, 60 m @ `1920x1080`) | 90 | 1.702 | 2.606 | 2.729 | 2.729 |
| `gpu.terrain` (`low`, ref @ `1920x1080`) | 75 | 1.842 | 2.016 | 2.016 | 2.016 |
| `gpu.sky` (`low`, ref @ `1920x1080`) | 75 | 1.057 | 1.137 | 1.150 | 1.150 |
| `gpu.atmosphere` (`low`, ref @ `1920x1080`) | 75 | 1.302 | 1.434 | 1.437 | 1.437 |
| `render.frame` (CPU, `low` @ `1920x1080`) | 300 | 0.390 | 0.668 | 0.875 | 1.285 |

- **`1280x720` low against the 1.00 ms budget:** `0.691 ms` p95, inside it. **`1920x1080` low:** `1.247 ms` p95, over it.
- **Speed > 50 m/s cutoff:** at 75.1 m/s the pass drew 0 cells. 0 errors.
- **The p95 is not stable from run to run.** Four complete runs today, `1280x720` low:

  | Run | Code | p50 (ms) | p95 (ms) | max (ms) | Note |
  | --- | --- | ---: | ---: | ---: | --- |
  | 1 | before review | 0.636 | 1.462 | 1.585 | over budget; script then waited on any histogram flush |
  | 2 | before review | 0.652 | 0.688 | 0.688 | after waiting for two `gpu.groundcover` windows |
  | 3 | review fixes | 0.348 | 0.893 | 2.007 | another agent ran browser tests on the GPU during this run |
  | 4 | review fixes | 0.649 | 0.691 | 0.814 | the committed report |

  Runs 2 and 4 agree and I believe they are the quiet-machine figure, with run 1 explained by the measurement window and run 3 by the shared GPU. I have not isolated either cause. In run 4 the `1920x1080` high p95 (2.606 ms) is also a spike over its 1.70 ms median.
- **Screenshots:** I looked at the five committed `1920x1080` PNGs from run 4. `meadow-low.png` and `meadow-high.png` show the same clumps at lower and higher blade counts; `meadow-off.png` is bare terrain; `redwold-fern.png` shows only the orange-red fern species; `dusk-translucent.png` shows brighter backlit blades against darker ground. No black blades. I cannot tell from them whether roots sit exactly on the ground.
- **Walk capture (`docs/log/gpu/2026-12-08-render-ground-cover/groundcover-walk.webm`, about 31 s, `1280x720`, 8.4 MB), re-recorded in run 4:** I cannot play video. From this recording I extracted frames at 8.00 s and 8.04 s (consecutive) and 20.0 s; the same clumps appear in the consecutive pair. That is not a check for popping or swimming. The swarm's verifier agent reported watching the earlier recording in full and seeing neither; this one has not been watched by anyone.

## Checks

Run locally on the Mac (headless Chromium, `apple · metal-3`) at `227ffa6`, after merging `main` `35bd172`:

- `pnpm check`: repo checks passed; Turbo `9 successful, 9 total` (4 from cache; the render tests ran).
- `@arcward/render`: 31 of 31 files, 142 of 142 tests passed. Ground cover: `cell.test.ts` 5, `species.test.ts` 3, `culling.test.ts` 8, `pass.browser.test.ts` 3.
- `@arcward/tool-bench`: 6 of 6 files, 24 of 24 tests (from cache).
- CI on the previous head `bf348d7` passed, including `pass.browser.test.ts` on the software adapter, but that was with the night-time golden.

## Not done, or not confirmed

- **CI has not run on `227ffa6`.** The new golden has visible blades and was written on Metal; thin blades may rasterise differently on CI's software adapter, and the test allows 1.5% of pixels to differ. If it fails there, the golden needs regenerating from a software run. Either way it is not the software-rendered stored image the task describes.
- **The wind and triangle-height fixes are tested through their CPU mirrors, not on the GPU.** The WGSL was edited to match and compiles and renders in the browser tests, but no test would catch the two drifting apart beyond the compared constants.
- **The new walk video has not been watched** (see above).
- **Not looked at in the game.** Everything above ran in the workbench. `GroundCoverPass` uses its own small tile cache until #309 gives it `TerrainPass`'s, and I have not opened `?flags=render-ground-cover` on a preview URL (none was posted on the pull request), which `AGENTS.md` asks for before merge.
- **`1920x1080` low is over 1 ms** on this machine. The budget is met only at `1280x720`.
