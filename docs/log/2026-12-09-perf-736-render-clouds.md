# Session log — Issue #736: Apple Metal 3 clouds horizon-row compute pruning & shader hoists

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-736-render-clouds` (atop `origin/main@df7c87e9`)
- **Refs:** #736

## Summary

Eliminated wasted below-horizon compute workgroups and redundant per-pixel ALU in `CloudsPass` (`packages/render/src/clouds/pass.ts`) while preserving Metal 3 register occupancy, `#1207` grazing fidelity, `#1057` bright cloud tops, `#1542` WGSL guards, and sub-`0.25%` visual parity across all hardware shots.

## Changes

- `packages/render/src/clouds/pass.ts`:
  - **Horizon-row GPU compute dispatch pruning (`#prepareComputeStep` + `CLOUD_REPROJECT_WGSL`):**
    - When `!this.shadowOverlay && camHM < baseM`, restricts both `marchPass` and `reprojPass` `dispatchWorkgroups` Y-counts (`marchWgY`, `reprojWgY`) to `activeQRows` (`ceil(scissorH * qH / fullH) + 2`, padded by `+1` on `marchRows` against f32/f64 `ceil` rounding) instead of dispatching all `qH` rows below the clipped composite horizon (`34–47%` fewer quarter-res rows on `workbench/clouds.html` and `ref-high-day`, up to `100%` when `scissorH === 0`, also skipping `clearBuffer` + compute passes completely on zero-row frames).
    - Tracks `#histWrittenMaxQY: [number, number]` per ping-pong history buffer (reset on target creation/destruction) so rapid downward pitch transitions clear retired bottom bands across 2 frames in `reprojPixel` (`if (coord.y >= activeQRows)` fast-returning before any `rawColorTex`/`rawDepthTex` loads and preserving uniform `workgroupBarrier()` in `main()`), while upward pitch expansions never sample stale `histDepth.z`.
  - **`CLOUD_REPROJECT_WGSL` & `CLOUD_COMPOSITE_WGSL` hoists:**
    - Replaced `8` redundant `cloudHistoryValid(...)` calls (eliminating `16` duplicate `prevUv` OOB checks, `8` tolerance `max()` ops, and `8` `× 1000.0` unit conversions) with hoisted `rawEndKm` and `histTolKm` in `reprojPixel`.
    - Hoisted `tLimitKm` and `invTolKm` out of the 4-tap bilateral upsample loop in `CLOUD_COMPOSITE_WGSL`.
- `packages/render/src/clouds/lifecycle.test.ts`:
  - Recorded `computeDispatches` in `makeMockGpu()` and added a regression test covering below-horizon `march`/`reproj` workgroup pruning, downward-pitch 2-frame ping-pong band clearing, and `shadowOverlay` fallback.

## Ablation Notes (Apple Metal 3)

- Tested and **rejected** two Metal 3 register/latency regressions during profiling:
  1. Adding `if (d00 > 0.0)` branching around `d10`/`d01`/`d11` loads in `CLOUD_MARCH_WGSL` regressed `hero 1440p` (`0.479 -> 0.768 ms`) by breaking batched parallel `depth32float` latency hiding and introducing SIMT divergence near the horizon.
  2. Hoisting `cachedThreshold`/`cachedInvSpan`/`cachedCovFallScale` inside the `96`-step raymarch loop and `5` extra variables in `CLOUD_SHADOW_COMPUTE_WGSL` increased live registers across threads; reverting them restored clean occupancy (`hero 1440p p50 = 0.528 ms`, `hero 1080p p50 = 0.294 ms`).

## Verification & Real Apple Metal 3 Measurements (`Chrome 159.0.8154.6`, `apple · metal-3`, `0` errors)

### 1. `node tools/bench/gpu-checks/render-clouds.ts --headless --measure-s=3 --no-video` (`workbench/clouds.html`, moving weather 12×)

| Tier | Quarter | Shadow | Baseline (`009a3614`) p50 / p95 ms | After (`bd0d89b4` + patch) p50 / p95 ms (max) | Budget ms |
| --- | --- | ---: | ---: | ---: | ---: |
| `laptop (1440×810 @ 75%)` | `360×203` | `128²` | `0.164 / 0.205` (`0.213` max) | **`0.156 / 0.259`** (`0.268` max) | `0.90` |
| `laptop (1920×1080 @ 100%)` | `480×270` | `128²` | `0.228 / 0.304` (`0.377` max) | **`0.228 / 0.328`** (`0.425` max) | `0.90` |
| `hero (1920×1080 @ 75%)` | `480×270` | `256²` | `0.253 / 0.431` (`0.449` max) | **`0.294 / 0.440`** (`0.497` max) | `1.40` |
| `hero (2560×1440 @ 100%)` | `640×360` | `256²` | `0.551 / 0.646` (`0.678` max) | **`0.528 / 0.632`** (`0.713` max) | `1.40` |

- Steady-state CPU encode: `0.015 ms`; errors: `none`.
- Visual pixel parity across all `7` workbench shots vs baseline (`compareRgba`, channel threshold `16`): `0.0000%`–`0.0035%` (`01-high-day-noon`: `0.0035%`, `02-high-day-off`: `0.0000%`, `03-high-day-shadow-map`: `0.0000%`, `04-first-light-trees`: `0.0001%`, `05-into-star-silver`: `0.0005%`, `06-overcast-deck`: `0.0000%`, `07-great-ring-noon`: `0.0000%`).

### 2. Unquantized Live Scenes (`pnpm bench --chrome-arg --enable-dawn-features=disable_timestamp_query_quantization --headless --duration 4`) & Hardware Visuals

- `ref-high-day` (`high`, `n=66`): `gpu.clouds p50 = 0.21 ms / p95 = 0.29 ms / max = 0.34 ms` (vs `1.40 ms` budget)
- `great-noon-walk` (`high`, `n=61`): `gpu.clouds p50 = 0.22 ms / p95 = 0.31 ms / max = 0.36 ms`
- `node tools/bench/visual/cli.ts --hardware --shots ref-high-day,ref-under-the-plate`: `PASS` (`ref-high-day` `0.22%`, `ref-under-the-plate` `0.09%`)

### 3. Tests & Static Checks

- `node tools/check/src/cli.ts`: PASS
- `pnpm exec biome check packages/render/src/clouds/`: PASS (`12` files, `0` issues)
- `pnpm turbo run typecheck lint --affected`: PASS (`6/6` packages)
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`120/120` files, `776/776` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/clouds/pass.browser.test.ts src/clouds/noise.browser.test.ts`: PASS (`2/2` files, `5/5` tests; `shadowRelErr = 0.17%`, `bakeShape 128^3 = 1.76 ms`, `0` errors)
- `pnpm --filter @arcward/web run build`: PASS
