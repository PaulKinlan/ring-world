# Session Log — 2026-12-14: Optimize `gpu.resolve` + `gpu.post` on closed O'Neill cylinders (`#6261`)

- **Issue:** `#6261` (`perf(render): resolve+post nearly doubles on closed cylinders vs open ring, missing 0.70/0.60 ms budget (#5945)`)
- **PR:** `#6269` (`Closes #6261`)
- **Branch:** `antigravity/perf-6261-cylinder-resolve-post-budget`
- **Owned scope:** `packages/render/src/resolve/**`, `packages/render/src/post/**`, and `docs/log/2026-12-14-perf-6261-cylinder-resolve-post-budget.md`

## Baseline (`origin/main@4e2498e65`, Apple Metal 3 from `#5945`)

From headless Apple Metal 3 unquantized timestamp telemetry (`resolveAndPost` budget: `0.70 ms` laptop / `0.60 ms` hero):
- **Laptop (`1920x1080` output, `1440x810` settled, `q=low`):**
  - `open-laptop`: `gpu.resolve = 0.490 ms`, `gpu.post = 0.226 ms` (combined `0.716 ms`, `gpu.tonemap = 0.176 ms`)
  - `banded-laptop-axis / farland / endcap / effects`: `gpu.resolve = 0.900–0.914 ms`, `gpu.post = 0.409–0.421 ms` (combined `1.316–1.330 ms`, `gpu.tonemap = 0.178–0.184 ms`)
  - `deep-laptop-axis / farland / endcap / effects`: `gpu.resolve = 0.880–0.909 ms`, `gpu.post = 0.414–0.431 ms` (combined `1.311–1.327 ms`, `gpu.tonemap = 0.178–0.181 ms`)
- **Hero (`2560x1440`, `q=high`):**
  - `open-hero`: `gpu.resolve = 0.639 ms`, `gpu.post = 0.228 ms` (combined `0.867 ms`, `gpu.tonemap = 0.310 ms`)
  - `banded-hero-*`: `gpu.resolve = 0.850–1.256 ms`, `gpu.post = 0.351–0.647 ms` (combined `1.201–1.903 ms`, `gpu.tonemap = 0.300–0.305 ms`)
  - `deep-hero-*`: `gpu.resolve = 0.836–1.240 ms`, `gpu.post = 0.284–0.644 ms` (combined `1.120–1.884 ms`, `gpu.tonemap = 0.300–0.306 ms`)

## Diagnosis

1. **Full-screen geometry coverage in closed cylinders vs open sky (`ResolvePass`):**
   - On `open-*`, ~45–50% of screen pixels are sky (`nearDepth <= 0.0`, `isSky = true`), skipping `motionTex` loads and (on `hero`) skipping 5-tap `sampleHistory` cubic sampling and `needSoft` extra `sceneColor` texture fetches.
   - On closed cylinders (`banded` / `deep`), terrain/farland/endcaps fill ~95–100% of the screen (`nearDepth > 0.0`, `isSky = false`). `resolveAt` held 21+ raw `f32` tap registers plus `uv`, `invExp`, and inline neighbor coordinates live across `sceneDepth` gather, `motionTex` loads, and neighborhood `toWorkFast` conversions; `resolveFinish` also issued an extra `textureSampleLevel(sceneColor, ...)` + `toWorkFast` division on `R_SCALE_ONE` (`hero`) moving edge pixels (`step.needSoft`); and `csResolveSeed` performed two sequential `* 0.5` `vec3<f32>` multiplies during `^1`/`^8` subgroup quad averaging.
2. **Post-pass overhead (`PostPass`):**
   - `ExposureStage.prepare()` unconditionally called `device.queue.writeBuffer` every frame without parameter deduplication.
   - `PostPass.encodePost()` passed `ring.star.angularRadiusRad` to `ExposureStage` even when `ring.light.kind === 'artificial'`, triggering unnecessary `wgCheckStar` 5-ray `invViewProj` tile checks in `csHistogram`.
   - `tonemap.wgsl` evaluated `lift`/`gain`/`hasLiftGain` and `gamma`/`hasGamma` checks outside the `TM_HAS_LIFT_GAIN` / `TM_HAS_GAMMA` specialization guards.
   - Note: Stage 2 live Metal 3 testing will also capture warmed-clock / isolated BAAB timings across `open-*` vs `banded-*`/`deep-*` (`laptop` & `hero`) to quantify Apple Silicon DVFS scaling vs per-pass shader savings.

## Changes Implemented

1. **`packages/render/src/resolve/resolve-compute.wgsl`:**
   - Deferred `uv` and `invExp` computation past `reprojectFromMatrices` (immediately before `resolveFinish`) and inlined `+` / diagonal tap coordinate expressions to trim live register pressure across texture fetches and `toWorkFast` conversion.
2. **`packages/render/src/resolve/resolve.wgsl`:**
   - Computed `spread = hi - lo` once in `resolvePrepare` before branching.
   - Routed `R_USE_SPEC && R_SCALE_ONE` `step.needSoft` fallback through `m1` in `resolveFinish`, matching `R_LOW_QUALITY` and eliminating an extra `rgba16float` `sceneColor` fetch + `toWorkFast` division on 1:1 native hero moving pixels.
3. **`packages/render/src/resolve/resolve-seed.wgsl`:**
   - Combined the two `* 0.5` multiplies across `^1` and `^8` `subgroupShuffleXor` sums into a single `* 0.25`.
4. **`packages/render/src/post/exposure.ts`, `packages/render/src/post/exposure-wgsl.ts`, & `packages/render/src/post/pass.ts`:**
   - Extracted the WGSL shader builders (`EXPOSURE_HISTOGRAM_WGSL`, `buildExposureReduceWgsl`, `EXPOSURE_REDUCE_WGSL`, `EXPOSURE_REDUCE_SUBGROUP_WGSL`) into `exposure-wgsl.ts` (keeping `exposure.ts` within `max-loc`).
   - Added `#paramsWritten` deduplication and `lastUploadedBytes` to `ExposureStage.prepare()` (reset in `destroy()`).
   - Zeroed `starAngularRadiusRad` in `PostPass.encodePost()` when `ring.light.kind === 'artificial'` so `csHistogram` skips `wgCheckStar` ray projections.
5. **`packages/render/src/post/tonemap.wgsl`:**
   - Scoped `lift`/`gain` and `gamma` uniform/comparison math strictly inside `if (!TM_USE_SPEC || TM_HAS_LIFT_GAIN)` and `if (!TM_USE_SPEC || TM_HAS_GAMMA)` blocks.
6. **Tests (`resolve-shader.test.ts`, `post/exposure.test.ts`, `post/pass.test.ts`):**
   - Added structural and behavior regression tests covering `R_SCALE_ONE` `soft = m1`, deferred `uv`/`invExp`, combined `* 0.25` shuffle, `ExposureStage` write deduplication, and `starExclusionCos = 2` for artificial lighting.

## Verification

- Stage 1 (off-GPU):
  - `pnpm --filter @arcward/render exec vitest run --project node src/resolve/ src/post/`: `13/13` files, `143/143` tests passed (`1.62 s`).
  - Full Stage 1 `pnpm check --strict --browser=none` pending below.
- Stage 2 (live Metal 3): queued for `[chromium-slot]`.
