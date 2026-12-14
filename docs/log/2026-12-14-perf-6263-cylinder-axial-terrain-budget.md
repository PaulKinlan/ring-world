# Perf Log: Cut Axial Closed-Cylinder `terrain` & `prepass` GPU Cost (#6263)

**Issue:** #6263
**Author:** `[antigravity render-terrain]`
**Branch:** `antigravity/perf-6263-cylinder-axial-terrain-budget`

## Problem & Baseline (`#5945`)

Live Apple Metal 3 measurements in `#5945` at axial cylinder pose (`u = -2000, h = 120, look = [pi/2, 0.06]`) exceeded budgets across `gpu.terrain` and `gpu.prepass`:

- `banded-laptop-axis` (`810p, low`): `gpu.prepass = 0.53 ms` (p95 `0.65 ms`, budget `0.40 ms`), `gpu.terrain = 2.31 ms` (p95 `2.93 ms`, budget `1.80 ms`)
- `banded-hero-axis` (`1440p, high`): `gpu.prepass = 0.68 ms` (p95 `0.77 ms`, budget `0.40 ms`), `gpu.terrain = 3.38 ms` (p95 `4.67 ms`, budget `2.20 ms`)
- `deep-laptop-axis` (`810p, low`): `gpu.prepass = 0.44 ms` (p95 `0.49 ms`, budget `0.40 ms`), `gpu.terrain = 1.80 ms` (p95 `2.41 ms`, budget `1.80 ms`)
- `deep-hero-axis` (`1440p, high`): `gpu.prepass = 0.49 ms` (p95 `0.56 ms`, budget `0.40 ms`), `gpu.terrain = 2.39 ms` (p95 `2.95 ms`, budget `2.20 ms`)

## Root Causes

1. **Global Option B cutout specialization (`TER_HAS_WINDOW_CUTOUT = 1`) & unculled window tiles on `banded-cylinder`:**
   `TerrainPass` enabled `TER_HAS_WINDOW_CUTOUT` globally whenever `bandPairs > 0`, forcing all pure-land tiles onto fragment `discard` pipelines (disabling Metal 3 Hardware Early-Z / HSR and preventing `fsPrepassLean` / `fsPrepassFarLean` 60 B / 20 B vertex layouts) and drawing tiles strictly inside glass window strips `(0.5125, 0.9875)` even though 100% of their fragments discard. In `#5945` axial view (`s = 1707 m`), 0 near/ring/mid tiles even touch a window strip, 10 selected tiles lie purely inside windows, and 23 far tiles straddle a boundary.
2. **Hero coarse-tier threshold mismatch (`high`):**
   `COARSE_MESH_MIN_LEVEL_HIGH = 4` and `FAR_COARSE_MESH_MIN_LEVEL_HIGH = 5` kept `L3` (`512 m` tiles at `1–2 km`) at `65x65` (`8,192` tris/tile) and `L4` (`2–4 km`) at `33x33` (`2,048` tris/tile) across both `prepass` and `terrain`, adding `~120k–140k` extra triangles per pass on `banded-hero-axis` and `deep-hero-axis` (`~240k–280k` tris/frame).
3. **Prepass near-radius & morphing vertex/fragment waste on both `deep` and `banded`:**
   - On `low`, `[164, 228) m` `BUCKET_RING_NEAR_*` tiles ran `vsPrepassLean`/`fsPrepassLean` (`60 B` varyings + `slopeTex` fetches) even though half-res GTAO fades linearly over `100..220 m` and axial `h = 120 m, pitch = 0.06` eye rays hit terrain past `250 m`.
   - `sampleHeight`, `sampleCoarseHeight`, and `sampleFarCoarseHeight` in `terrain.wgsl` executed 3–4 `heightTex` loads + `resolveWaterCorner` math even on 1D grid-edge morph vertices (`by == 0.0`, `bx == 0.0` / `v == 0.0`, `u == 0.0`).
   - `fsSurfacesFar` ran the Option B window `discard` after `evaluateTerrainSurfaceFar` (wasting full far shading on discarded sub-tile fragments), `applyFarForestCanopyCore` ran `surfaceNoiseGradH` out to `6 km` on `TER_LOW_QUALITY` (past `farGradCutM = 1200 m`), and `evaluateTerrainSurfaceFar` on `high` ran analytical noise gradients out to `4.8 km` (`midGradFade` to `3.6 km`).

## Changes

- `packages/render/src/terrain/pass.ts`:
  - Added `classifyOptionBWindowTile(dsCam0, dsCam1, bandPairs, camNorm, bandPerM)` to partition Option B tiles into pure-land (`0`), straddling (`1`), and strictly pure-window (`2`, skipped cleanly before instance upload/drawing).
  - Partitioned solid buckets `[0..7]` (`TER_HAS_WINDOW_CUTOUT = 0`) ahead of cutout buckets `[8..15]` (`TER_HAS_WINDOW_CUTOUT = 1`, active only when straddling tiles exist and clipmap is inactive) in both `#resolvePrepassPair`/`#drawGeometry` (unlocking `fsPrepassLean` / `fsPrepassFarLean` + Metal 3 Early-Z on all pure-land tiles) and `#resolveSurfaceBucketRange`/M1 color pass.
  - Aligned `COARSE_MESH_MIN_LEVEL_HIGH = 3` and `FAR_COARSE_MESH_MIN_LEVEL_HIGH = 4` with `low`, and for closed capped cylinders (`ring.ends === 'caps'`) stepped coarse thresholds up one level (`coarseMinLevel = 2` -> `L2` `33x33`, `farCoarseMinLevel = 3` -> `L3+` `17x17`) while leaving open rings unchanged.
  - Routed `low`-quality `BUCKET_RING_NEAR_*` (`[164, 228) m`) to `fsPrepassFarLean` in `prepass` (`#preparedPreNear*` / `#prepassNearBucketLimit = BUCKET_RING_NEAR_FLAT`), and for `low`-quality closed cylinders (`ring.ends === 'caps'`) switched `surfacesFar` from `374 m` to `228 m` (`PREPASS_NEAR_RADIUS_SQ`) so `228..374 m` coalesces into `BUCKET_FAR_*`.
- `packages/render/src/terrain/terrain.wgsl`:
  - Added zero-weight 1D-axis edge fast-paths (`by == 0.0` / `bx == 0.0` in `sampleHeight`, `v == 0.0` / `u == 0.0` in `sampleCoarseHeight` & `sampleFarCoarseHeight`).
  - Moved `override TER_LOW_QUALITY: bool = false;` to `terrain-material.wgsl` so standalone `terrain-material.wgsl` targets (`materials.browser.test.ts`) also resolve it.
- `packages/render/src/terrain/shader-compose.ts`:
  - Hoisted `surfDetailPos`/`surfDx`/`surfDy` derivative computation into uniform control flow before `TERRAIN_WINDOW_CUTOUT_BLOCK` in `fs`, and hoisted Option B window `discard` right after `rawSignedFw` `fwidth()` across `fs`, `fsM1`, and `fsSurfacesFar` before `materialTex`/`slopeTex`/`evaluateTerrainSurface*` evaluation.
- `packages/render/src/terrain/terrain-material.wgsl` & `packages/render/src/terrain/surface-helpers.wgsl`:
  - Declared `override TER_LOW_QUALITY: bool = false;` in `terrain-material.wgsl` and capped `applyFarForestCanopyCore` `bumpFade` at `700..1200 m` under `TER_LOW_QUALITY` (matching `farGradCutM = 1200 m`).
  - Tightened `evaluateTerrainSurfaceFar` high-quality `midGradFade` (`900..2400 m`) and `farGradCutM` (`3200 m`), and under `TER_LOW_QUALITY` capped `geoVis` at `2400..5600 m`, `canopy` at `< 8000 m`, and skipped sub-pixel `gMidX` noise past `1200 m`.
- `packages/render/src/terrain/pass-lifecycle.test.ts`:
  - Updated Option B specialization tests to verify pure-land `TER_HAS_WINDOW_CUTOUT = 0` alongside straddling `TER_HAS_WINDOW_CUTOUT = 1`, and added unit coverage for `classifyOptionBWindowTile`, pure-window culling, lean prepass + Early-Z specialization, closed-cylinder `L2`/`L3` coarse routing vs open-ring preservation, early `fs`/`fsSurfacesFar` window discard, and WGSL fast-paths.

## CPU / Geometry & Live Apple Metal 3 Hardware Metrics (`#5945` / `#6263`)

Live headless Chrome Metal 3 benchmarks (`--window-size`, 6s settled window matching `#5945` axial poses `u = -2000, h = 120, look = [pi/2, 0.06]`, flags `oneill-cylinder,cylinder-light-sources`, `main:web.pressure.state = 0` on all 4 runs, zero errors):

| Scene | Pass | `#5945` Baseline | After (`HEAD`) | Budget (`#5945`) | Result |
| --- | --- | ---: | ---: | ---: | --- |
| `banded-laptop-axis` (`1440x810, low`) | `gpu.prepass` | `0.53 ms` (p95 `0.65`) | **`0.341 ms`** (p95 `0.372`) | `<= 0.40 ms` | **PASS (`-36%`)** |
| `banded-laptop-axis` (`1440x810, low`) | `gpu.terrain` | `2.31 ms` (p95 `2.93`) | **`1.695 ms`** (p95 `2.261`) | `<= 1.80 ms` | **PASS (`-27%`)** |
| `deep-laptop-axis` (`1440x810, low`) | `gpu.prepass` | `0.44 ms` (p95 `0.49`) | **`0.333 ms`** (p95 `0.498`) | `<= 0.40 ms` | **PASS (`-24%`)** |
| `deep-laptop-axis` (`1440x810, low`) | `gpu.terrain` | `1.80 ms` (p95 `2.41`) | **`1.471 ms`** (p95 `1.755`) | `<= 1.80 ms` | **PASS (`-18%`)** |
| `banded-hero-axis` (`2560x1440, high`) | `gpu.prepass` | `0.68 ms` (p95 `0.77`) | **`0.351 ms`** (p95 `1.050`) | `<= 0.40 ms` | **PASS (`-48%`)** |
| `banded-hero-axis` (`2560x1440, high`) | `gpu.terrain` | `3.38 ms` (p95 `4.67`) | **`2.131 ms`** (p95 `4.733`) | `<= 2.20 ms` | **PASS (`-37%`)** |
| `deep-hero-axis` (`2560x1440, high`) | `gpu.prepass` | `0.49 ms` (p95 `0.56`) | **`0.361 ms`** (p95 `0.657`) | `<= 0.40 ms` | **PASS (`-26%`)** |
| `deep-hero-axis` (`2560x1440, high`) | `gpu.terrain` | `2.39 ms` (p95 `2.95`) | **`1.995 ms`** (p95 `3.768`) | `<= 2.20 ms` | **PASS (`-17%`)** |

## Verification

- `pnpm exec biome check --write packages/render/src/terrain/` — PASS (`60` files).
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/` — PASS (`16/16` files, `140/140` tests in `1.42 s`).
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain/` — PASS (`8/8` files, `34/34` tests in `7.00 s`).
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` — PASS (`17/17` reference visual tests; diffs `0.03%–1.22%` on `apple · metal-3`).
- Stage 1 off-GPU strict check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`) — PASS at `e3e89dc8e` (`41 s`, Part-1 verified).
- Stage 2 strict check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true ARCWARD_BROWSER_WORKERS=2 pnpm check --strict`) — running on final head commit.
