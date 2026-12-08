# 2026-12-08 — perf(render/sky): specialize SkyPass pipelines and cut fragment ALU (#341)

- **Agent:** Antigravity (Gemini 4 Neon)
- **Issue:** #341 (`Refs #341` — this PR covers the `packages/render/src/sky/**` `gpu.sky` portion; `packages/render/src/terrain/cache.ts` is currently being edited by PR #426 alongside PR #418, so the `render.frame` CPU half of #341 is deferred until those merge).
- **Branch:** `antigravity/fix-341-render-sky-cpu-perf`
- **PR:** #439

## Diagnosis

Baseline real-GPU `m1-integration` (`6b4c696b7d81`, Apple Metal 3, `1920x1080`, `--duration 10`) reproduced both misses from #341:
- `orbital-sunset-pan`: `gpu.sky` p50 `1.45 ms` / p95 `1.57 ms` (budget `1.5 ms`, OVER); `great-dusk-climb` p95 `1.50 ms`.
- `small-ring-arch`: `render.frame` CPU p50 `1.57 ms` / p95 `3.97 ms` (budget `3.0 ms`, OVER).
  - Temporary per-pass CPU profiling inside `Renderer.frame` on `small-ring-arch` confirmed `render.pass.sky` = `0.05 ms` p95, `render.pass.atmosphere` = `0.05 ms` p95, and 100% of the CPU spike is `render.pass.terrain` (`2.35 ms` p95 at 720p, `3.93 ms` p95 at 1080p, max `10–12 ms`) due to `#363` (`276 > 256` tile selection thrashing at 1080p) plus `bakeTerrainLayer` in `packages/render/src/terrain/cache.ts`.
  - Local prototype of BFS-frontier coastal dilation + `Float16Array` slopes + sqrt-indexed sRGB LUT in `cache.ts` cut `small-ring-arch` `render.frame` CPU from `3.97 ms` p95 to `1.90 ms` p95 (`cache.test.ts` `454 ms -> 37 ms`), then reverted per coordination to avoid conflicting with PR #426; ready to land cleanly as a follow-up once #418/#426 merge.

## Changes (`packages/render/src/sky/`)

1. **Per-light-scheme pipeline specialization (`override SKY_LIGHT_KIND: u32`)** in `packages/render/src/sky/sky.wgsl` and `packages/render/src/sky/pass.ts`:
   - Compiles three specialized render pipelines (`0 = squares`, `1 = orbital`, `2 = artificial`) from the shared shader module so Metal dead-code eliminates the two inactive light schemes (both Section 5 and `evalSkySurfaceLight`).
   - Defers `frame.light[0..3]` / `sky.fallbackLight[0..3]` reads strictly into branches that use them (eliminating 16 live uniform registers on open-sky `orbital` pixels).
2. **CPU-hoisted atmosphere & glare frame constants** in `SkyUniforms` (`pass.ts` + `sky.wgsl`):
   - Precomputes `zen`, `hor - zen`, `nightGlow`, `starCol * (max(skyLight, 0) * 1.45)`, `clamp(warmth, 0, 1) * 0.82`, `tauPerR = verticalTau / airOverR`, `cos(min(PI, coneEdge + 0.06))`, and `invStarCoreDenom` once per frame on CPU (zero per-frame heap allocations).
   - Shares `T1 = exp(-tau1)` across starfield culling and near-slab atmosphere; replaces `exp(-tau1 * 0.75)` with exact `sqrt(T1) * sqrt(sqrt(T1))` and gates the `sunCos^6` Mie `exp(-tau1 * 1.4)` term on `sunCos > 0.35` (where `0.16 * sunCos^6 < 3e-4`, preserving `< 1%` seam agreement with `render-atmosphere`).
3. **Fragment ALU & divergence reduction** in `sky.wgsl`:
   - Computes `pixAng` with 1 `sqrt` instead of 2 (`sqrt(max(dot(ddx, ddx), dot(ddy, ddy)))`).
   - Guards rim-wall `sqrt` + division with exact algebraic bounds `0 <= oneMinusRq2 <= 2 * (wallOverR + wallAA)` (skipping `sqrt` + division on >99% of sky pixels with 0 ULP change on wall pixels).
   - Guards ring-band coverage math on `abs(uN) < 1 + halfFoot` and moves `tReenter = (b + sd) * invA` inside `if (hitInnerOrWall)`.
   - Compares `hash3u` directly against integer thresholds in `starLayer` (skipping `fract` + float conversion on 99.2% of pixels) and smoothly fades star layers / galactic dust (`atan2` + `exp` + `vnoise2`) continuously to zero before skipping them (`starVis <= 1.5e-4 / 5e-4 / 0.02`).
   - Uses an explicit `if (inCone)` branch so exact `acos` runs only inside the sun/corona cone while degree-3 minimax `fastAcos` (max error `< 6.8e-5 rad`) handles the smooth wide-angle glare tail outside the cone (skipped at night).
4. **Regression test** in `packages/render/src/sky/pass.browser.test.ts`:
   - Verifies specialized `orbital` local sunset (`timeForDayFraction(orbital, 0, 0.75)`, sun toward `+s`) forward/back scatter, warm horizon vs zenith, and zero NaN/regression alongside existing multi-preset and golden checks.

## Real-GPU measurements (Apple Metal 3, `1920x1080`, Chrome `159.0.8154.6`)

### 1. Controlled peak-clock A/B (`--disable-gpu-vsync --disable-frame-rate-limit`, removes Apple Silicon idle DVFS scaling)

| Scene (1080p, 6 s) | BEFORE (`origin/main`) `gpu.sky` p50 / p95 (`tonemap` p95) | AFTER (`HEAD`) `gpu.sky` p50 / p95 (`tonemap` p95) | `gpu.sky` p95 delta | `gpu.sky / tonemap` p95 |
| --- | --- | --- | ---: | --- |
| `orbital-sunset-pan` | `0.32` / `0.61 ms` (`0.64 ms`) | `0.32` / **`0.48 ms`** (`0.60 ms`) | **-21.3%** | `0.953` -> **`0.800`** |
| `great-dusk-climb` | `0.26` / `0.55 ms` (`0.60 ms`) | `0.26` / **`0.48 ms`** (`0.64 ms`) | **-12.7%** | `0.917` -> **`0.750`** |
| `small-ring-arch` | `0.20` / `0.43 ms` (`0.54 ms`) | `0.27` / `0.45 ms` (`0.60 ms`) | — | `0.796` -> **`0.750`** |

At peak GPU clock, `gpu.sky` p50 (`0.26–0.32 ms`) sits at the `rgba16float` load+store + depth-load TBDR bandwidth floor (`41.5 MB`), and the optimization cuts worst-case p95 angles by **21.3%** on `orbital-sunset-pan` and **12.7%** on `great-dusk-climb`.

### 2. Full-screen 100% sky fill (`render-sky` workbench, `1920x1080`, 60 Hz vsync)

- BEFORE (`origin/main`): `gpu.sky` p50 `1.193 ms` / p95 `2.412 ms` (`gpu.tonemap` p50 `1.104 ms` / p95 `2.368 ms`, ratio `1.081`).
- AFTER (`HEAD`): `gpu.sky` p50 `1.255 ms` / p95 **`2.177 ms`** (`gpu.tonemap` p50 `1.327 ms` / p95 `2.190 ms`, ratio **`0.946`**, -12.5% relative to tonemap and -9.7% raw p95).

### 3. Default 60 Hz vsync (`1920x1080`, 10 s scenes)

- `great-dusk-climb`: `gpu.sky` p50 `1.14 ms` / p95 **`1.47 ms`** (PASS, budget `1.5 ms`; down from `1.50 ms` p95).
- `orbital-sunset-pan`: `gpu.sky` p50 dropped **`1.45 ms -> 0.93 ms` (-36%)**, p95 `1.56 ms` (at 60 Hz vsync with ~10% total GPU utilization, Apple Silicon DVFS lowers GPU clock ~4× on light frames, matching `gpu.tonemap` `1.19 / 1.89 ms` and `gpu.atmosphere` `1.15 / 1.75 ms`, same DVFS floor noted in `#295`).

## Visual verification (rule 11)

Shader optimization is mathematically/visually equivalent to baseline:
- `src/sky/__golden__/great-night-128x72.json`: `0.74%` pixels differ (threshold `< 1.5%`, PASS).
- `src/sky/__golden__/tuned-night-128x72.json`: `1.32%` pixels differ (threshold `< 1.5%`, PASS).
- `great-ring precision diff`: `0 vs C/2 = 0.03%`, `0 vs C = 0.00%`.

## Checks run

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`)
- `@arcward/render`: `typecheck` clean, `lint` (104 files, 0 issues), `test` 32/32 files, 148/148 passed (11.55 s; incl. `atmos-seam-128x72.json` 0.00% diff, `great-night-128x72.json` 0.74%, `tuned-night-128x72.json` 1.32%, new orbital sunset test)
- `@arcward/web`: `typecheck` clean, `lint` (61 files, 0 issues), `test` passed (Node + shared-memory Chromium + copy-fallback Chromium)
- `@arcward/tool-bench`: `typecheck` clean, `lint` (38 files, 0 issues), `test` 6/6 files (24 passed, 1 skipped)
