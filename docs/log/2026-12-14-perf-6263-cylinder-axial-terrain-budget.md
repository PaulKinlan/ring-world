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
  - Aligned `COARSE_MESH_MIN_LEVEL_HIGH = 3` and `FAR_COARSE_MESH_MIN_LEVEL_HIGH = 4` with `low`, keeping `L0..L2` at `65x65` out to `~1 km` while routing `L3` to `33x33` and `L4+` to `17x17`.
  - Routed `low`-quality `BUCKET_RING_NEAR_*` (`[164, 228) m`) to `fsPrepassFarLean` in `prepass` (`#preparedPreNear*` / `#prepassNearBucketLimit = BUCKET_RING_NEAR_FLAT`).
- `packages/render/src/terrain/terrain.wgsl`:
  - Added zero-weight 1D-axis edge fast-paths (`by == 0.0` / `bx == 0.0` in `sampleHeight`, `v == 0.0` / `u == 0.0` in `sampleCoarseHeight` & `sampleFarCoarseHeight`).
- `packages/render/src/terrain/shader-compose.ts`:
  - Hoisted `fsSurfacesFar` Option B cutout discard right after `rawSignedFw` `fwidth()` and before `materialTex`/`slopeTex`/`evaluateTerrainSurfaceFar`.
- `packages/render/src/terrain/terrain-material.wgsl` & `packages/render/src/terrain/surface-helpers.wgsl`:
  - Capped `applyFarForestCanopyCore` `bumpFade` at `700..1200 m` under `TER_LOW_QUALITY` (matching `farGradCutM = 1200 m`).
  - Tightened `evaluateTerrainSurfaceFar` high-quality `midGradFade` (`900..2400 m`) and `farGradCutM` (`3200 m`).
- `packages/render/src/terrain/pass-lifecycle.test.ts`:
  - Updated Option B specialization tests to verify pure-land `TER_HAS_WINDOW_CUTOUT = 0` alongside straddling `TER_HAS_WINDOW_CUTOUT = 1`, and added unit coverage for `classifyOptionBWindowTile`, pure-window culling, lean prepass + Early-Z specialization, `L3`/`L4+` coarse routing on `high`, and WGSL fast-paths.

## CPU / Geometry Metrics (Axial Cylinder Pose `#5945`)

Measured with `selectTiles` + `classifyOptionBWindowTile` (`cam = { ts0: 26, s: 43, u: -2000, h: 120 }`, `yaw = pi/2, pitch = 0.06, fovRad = 0.882, refH = 20`, conservative bounds `[-20, 420]`):

| Preset | Selected Tiles | Culled Pure-Window | Drawn (`Solid / Cutout`) | Prepass Near Lean (`before -> after`) | Triangles/Pass (`before -> after`) | Delta |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| `banded-laptop-axis` | 100 | 10 | 90 (`67 / 23`) | `0 -> 12` (+ `55` far lean) | `421,376 -> 414,720` | `-1.6%` (`-10` tiles, `74%` Early-Z) |
| `banded-hero-axis` | 124 | 10 | 114 (`91 / 23`) | `0 -> 20` (+ `71` far lean) | `754,688 -> 614,400` | `-18.6%` (`-10` tiles, `80%` Early-Z) |
| `deep-laptop-axis` | 116 | 0 | 116 (`116 / 0`) | `19 -> 12` (`-37%`) | `403,456 -> 403,456` | `0.0%` (`-33%` height taps, low canopy grad cap) |
| `deep-hero-axis` | 140 | 0 | 140 (`140 / 0`) | `20 -> 20` (`-16.6%` tris) | `722,944 -> 603,136` | `-16.6%` (`-240k` tris/frame) |

## Verification

- `pnpm exec biome check --write packages/render/src/terrain/` — PASS (`60` files).
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/` — PASS (`16/16` files, `139/139` tests in `1.23 s`).
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS (`0` errors).
- Stage 1 off-GPU strict check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`) — pending below.
- Live Apple Metal 3 BAAB (`gpu.terrain`, `gpu.prepass` across `banded-laptop-axis`, `banded-hero-axis`, `deep-laptop-axis`, `deep-hero-axis`) + Stage 2 `--strict` — pending `[chromium-slot]`.
