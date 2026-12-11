# Session Log: Scenery Pass Dormant Early-Outs & CPU Packing Optimization (`#5009`, `#4722`)

- **Date:** 2026-12-11
- **Author / Tool:** `[antigravity]` (Antigravity `render-trees`)
- **Branch:** `antigravity/perf-5009-scenery-dormant-earlyout` (rebased/fast-forwarded onto `origin/main` `e513ec822`)
- **Issues:** `Refs #5009, Refs #4722`

## Summary

Audited all `50` non-excluded default-on scenery passes in `SCENERY_DEFAULT_FLAGS` (staying strictly outside excluded passes: `valley-mist/`, `lenticular-caps/`, `hdr/`, `frame/renderer.ts`, `signal-fires/`, `terrain/`, `shadows/`, `building/`, `water/`, `clouds/`, `groundcover/`, `post/`, `reflections/`, `shelter-hearth/`, `resolve/`, `ambient/`, and `packages/core/`). Found and eliminated redundant `queue.writeBuffer` uploads, uncached per-cell CPU terrain probing, missing encoder/layout pre-upload guards, and biome/3D-culling dormancy leaks across `9` passes with **zero visual change when active**.

## What Was Changed

1. **`arch-optics` (`packages/render/src/arch-optics/{model,pass,pass.test}.ts`):**
   - Tightened `shouldSkipArchOptics` to match `arch-optics.wgsl` channel thresholds (`glintGain > 0.001 && ocean > 0.005`, `atmo > 0.05 && (terminatorGain > 0.001 || cloudGain > 0.001)`), preserving active `orbital` local midnight lighting on the far sunlit half of the ring.
   - Hoisted `!this.#layout` and unusable standalone encoder (`!ctx.colorView || !ctx.depthView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'`) checks ahead of `writeSkyCameraUniforms`, `packArchOpticsUniforms`, and `queue.writeBuffer`.
   - Added zero-allocation `u32` uniform comparison deduplication (`#uniformsU32` vs `#lastUniformU32`, reset in `destroy()`/`init()`), plus `lastUploadedBytes` tracking (`0` on steady/skipped frames).

2. **`geothermal-plumes` (`packages/render/src/geothermal-plumes/{placement,pass,pass.test}.ts`):**
   - Added a zero-allocation per-cell & active-neighborhood vent cache inside `GeothermalPackScratch` (`cache.cellMap` + `cache.winVents` preserving exact `(duCell, dsCell)` order for `0`-ULP output parity), returning `0` in `O(1)` (`~0` probes) when the cell window has `0` active vents or when `cam.h` sits above/below `[winMinH, winMaxH] ± maxDist`.
   - Added `u32` instance upload deduplication (`#instancesU32` vs `#lastInstancesU32` + `#lastUploadedInstanceCount`, reset in `init()`/`destroy()`) and `lastUploadedBytes` tracking, cutting steady-state `reducedMotion` uploads to `0` `writeBuffer` calls (`0 B`).

3. **`coastal-surf` (`packages/render/src/coastal-surf/{pass,pass.test}.ts`):**
   - Hoisted `!this.#layout` check before `packCoastalSurfInto` and `queue.writeBuffer`.
   - Added zero-allocation `u32` deduplication on both `#uniformBuffer` (`48 B`) and `#storageBuffer` (`up to 2,880 B`) plus `lastUploadedBytes` tracking (`0` on steady frames, `0` storage uploads when only `timeS` advances on a static shoreline).

4. **`banner-clouds` (`packages/render/src/banner-clouds/{placement,pass.test}.ts`):**
   - Added an active resolved-neighborhood cache (`matchesWindow`, `beginWindow`, `addWindowPlume`, `finishWindow`) on `BannerCloudsCellCache` so stationary/intra-cell frames bypass all `225` `Map.get()` lookups — turning barren `no-summits` terrain into an `O(1)` early exit while preserving `0`-ULP active output parity.

5. **Biome, Altitude & Pre-Light Dormancy Gates:**
   - **`sand-devils` (`placement.ts`, `pass.ts`, `pass.test.ts`):** Skips non-arid generators (`glacial-icecap-v1`, `glacial-lagoons-v1`, `alpine-fjord-v1`, `coral-atoll-v1`, `braided-delta-v1`, `cloud-forest-v1`) and orbital altitude (`camH > computeSandBasinCeilingM(ring) + 70 + SAND_DEVILS_MAX_RADIUS_M`) before `lightAtInto`; added conservative 3D sphere culling (`d2dSq + minDh^2 > maxR2`) matching `sand-devils.wgsl` (accounting for Ringworld cylinder curvature lift).
   - **`canopy-mist` (`placement.ts`, `pass.test.ts`):** Added arid/glacial/atoll/volcanic generator skip (`desert-dunes-v1`, `salt-flats-v1`, `mesa-buttes-v1`, `badlands-hoodoos-v1`, `glacial-icecap-v1`, `coral-atoll-v1`, `volcanic-caldera-v1`) returning `'no-canopy'` with `0` probes and `0` GPU writes.
   - **`diamond-dust` (`placement.ts`, `pass.test.ts`):** Added warm-biome skip (`desert-dunes-v1`, `salt-flats-v1`, `badlands-hoodoos-v1`, `mesa-buttes-v1`, `coral-atoll-v1`, `volcanic-caldera-v1`) before `lightAtInto` (`'warm-air'`), and replaced per-crystal `Math.hypot` with squared-distance `dist2 > maxRange2` culling.
   - **`alpine-spindrift` (`placement.ts`, `pass.test.ts`):** Added arid/atoll/volcanic generator skip returning `'no-peaks'` before snowline/cell probing (`alpine-spindrift/pass.ts` already guards `!this.#layout` and unusable standalone encoders before `writeBuffer`).
   - **`lagoon-shafts` (`pass.ts`, `pass.test.ts`):** Moved `!this.#active`, `wrecked`, and `lagoonShaftsBiomeMode(ring) === 'excluded-biome'` checks ahead of `lightAtInto`, preserving exact `lagoonShaftsSkipReason` priority while avoiding sunlight math on excluded biomes.

## Measurements (Vite SSR Node Audits Across All 50 Passes)

- **Warm-JIT steady-movement probe (`great-archipelago-v1`, `h = 120 m`, 2,000 frames after 300-frame warmup):**
  - `geothermal-plumes`: `76.82 us` -> `20.01 us` (**`-74.0%` CPU**; `0` probes after cold cell build; `0 B` steady-state upload under `reducedMotion`).
  - `banner-clouds`: `56.65 us` (`0` draws) -> `< 4.30 us` (sub-threshold in top-22 table, **`> -92%` CPU**).
  - `arch-optics`: `14.90 us` -> `7.26 us` (**`-51.3%` CPU**; `steady_wb = 0.0`, `0 B` down from `144 B/frame`; `atmo <= 0.05` & zero-gain skip to `0` draws).
- **Dormancy & steady-frame upload matrix (`audit-scenery-2` & `audit-scenery-4`):**
  - `steady_wb = 0.0`, `steady_bytes = 0` across all `50` scenery passes under steady frame inputs.
  - `no_encoder_standalone`: `0` `writeBuffer` / `0` draw leaks across all `50` passes (eliminated `arch-optics` `wb=1, draw=0` leak).
  - Biome skips active across `desert-dunes-v1`, `glacial-icecap-v1`, `coral-atoll-v1`, `volcanic-caldera-v1` (`0` draws, `0` `writeBuffer`s on non-applicable passes).

## Verification

- `vitest run --project node --repeats 5` across all `9` modified scenery test suites (`arch-optics`, `geothermal-plumes`, `coastal-surf`, `banner-clouds`, `sand-devils`, `canopy-mist`, `diamond-dust`, `alpine-spindrift`, `lagoon-shafts`): **`9/9` files / `56/56` tests × 5 repeats PASS (`5.05 s`)**.
- `@arcward/render` Biome lint (`biome check .`): **`Checked 1154 files in 3s. No fixes applied.`**
- `@arcward/render` TypeScript (`tsc --noEmit -p tsconfig.json`): **PASS (`0` errors)**.
- Full workspace `pnpm check --browser=none` (`origin/main` `e513ec822`): **`pnpm check passed on e513ec822 in 95 s`** (`19/19` repo checks in `26.2 s`; `7/7` Turbo tasks; `@arcward/render:test:node` **`301/301` / `2,146/2,146`**; `@arcward/web:test:node` **`321/321` / `1,887/1,887`**; `@arcward/web:build` PASS).
- Full workspace uncached `pnpm check` (`c3c79c7ac`, merged with `origin/main` `7bc51eed0`): **`pnpm check passed on c3c79c7ac in 68 s`** (`repo checks: passed in 3.4 s`; `@arcward/render:lint` `1,173` files; `@arcward/render:typecheck` PASS; `@arcward/render:test:node` **`306/306` / `2,173/2,173`** in `24.33s`; `@arcward/web:test:node` **`330/330` / `1,953/1,953`** in `25.93s`; `@arcward/render:test:browser` **`0 cached` on real Apple Metal 3**, `f16=true, sw=false`: **`184 passed | 1 skipped (185)` / `547 passed | 1 skipped (548)`** in `15.92s`, `17.1 s` total, skipping standard `models/material/screenshots.browser.test.ts`; all `9` modified scenery browser suites passed: `arch-optics` `0.0250 ms` CPU, `diamond-dust` `0.065 ms` CPU `cacheHit=true`, `alpine-spindrift` `0.035 ms` CPU `cacheHit=true`, `sand-devils` GPU `p50=0.0250 ms` / `p95=0.1385 ms`, `lagoon-shafts` GPU `p50=0.0405 ms` / `p95=0.0585 ms`, `canopy-mist` GPU `p50=0.1680 ms` / `p95=0.2245 ms`, `coastal-surf` `0.070 ms` CPU `cacheHit=true`, `banner-clouds` `0.0300 ms` CPU `cacheHit=true`, `geothermal-plumes` GPU `p50=0.1024 ms` / `p95=0.1713 ms`).
