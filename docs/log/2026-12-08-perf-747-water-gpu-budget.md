# Session log — Issue #747: optimize WaterPass GPU budget on Apple Metal 3

- **Tool / model:** `[antigravity hydrogen-l-tf-high]`
- **Date:** 2026-12-08
- **Branch:** `antigravity/perf-747-water-gpu-budget`
- **Closes:** #747

## Problem

On Apple Metal 3 (`Chrome 159.0.8154.6`, hardware WebGPU), `WaterPass` exceeded `GPU_PASS_BUDGETS_MS.water` (`0.60 ms` laptop / `1.20 ms` hero):
- Integrated `pnpm bench` (`#735` / `#745`): `stormy-sea` (`high`) measured `1.99 / 2.56 ms` and `river-noon` (`low`) measured `0.68 / 0.73 ms`.
- Standalone `render-water.ts` (`main` baseline in `docs/log/gpu/2026-12-08-render-water.md`): `stormy-sea` hero `5.004 / 5.417 ms` (`2560x1440`) and `river-bend` laptop `1.696 / 1.798 ms` (`1920x1080`).

Three main bottlenecks drove excess vertex, fragment, and rasterizer work:
1. `WaterPass.#prepareFrame` submitted all resident cache tiles without horizontal camera frustum or `farFadeEndM` culling, and `GpuWaterTileCache` did not refresh LRU timestamps on draw.
2. Every wet tile (including coarse `level >= 2` and distant tiles) drew the full `65x65` + 4-edge skirt index buffer (`8,704` triangles/tile) and evaluated all 5 Gerstner waves per vertex in `water.wgsl`.
3. `evaluateSurfaceDetail` ran dual-phase jittered capillary ripples (`4x valueNoiseGradW` + `valueNoiseW`) out to `420 m`, and `fs` sampled `reflectionTex` even when `ReflectionsPass` was not active.

## Changes

- `packages/render/src/water/tiles.ts`:
  - Added zero-allocation `GpuWaterTileCache.touchSlot(slot)` so actively drawn wet tiles stay hot in LRU eviction order.
- `packages/render/src/water/pass.ts`:
  - Added camera horizontal-wedge frustum + `farFadeEndM` culling in `#prepareFrame` (preserving an `edgeM`/192 m near safety ring so underfoot waves never clip) and called `cache.touchSlot(slot)` on visible tiles.
  - Added a shared stride-4 coarse grid index buffer (`buildTerrainCoarseIndices(TILE_QUADS, 4)`, 16x fewer triangles) in `init()` (with matching `destroy()` cleanup) and partitioned visible instances in `#prepareFrame` (`level < 2 && dist < 96 m` fine vs coarse) drawn via `#drawBatches`.
  - Wired `flowAndDepth.w` (`#paramsData[23]`) to signal whether a live `ReflectionsPass` view (`realReflection`) is bound.
- `packages/render/src/water/water.wgsl`:
  - Reduced distant Gerstner wave octaves in `vs` (`2` waves beyond `240 m`, skipped beyond `1,800 m`).
  - Tightened capillary ripple range (`32..180 m`) and gated two-phase flow advection to `distM < 75 m`, falling back to single-phase beyond `75 m`.
  - Skipped `reflectionTex` SSR fetch in `fs` via `sampleReflectionProbe` when `hasReflection` is `0`.
- `packages/render/src/water/pass.test.ts` & `packages/render/src/water/tiles.test.ts`:
  - Added unit tests covering behind-camera and out-of-range tile culling, fine vs coarse two-batch `drawIndexed` dispatch, buffer cleanup on `destroy()`, and `touchSlot` LRU preservation.

## Real Apple Metal 3 GPU verification

1. **`pnpm bench --headless --duration 4 river-noon stormy-sea`** (`apple · metal-3`, Chrome `159.0.8154.6`, `1280x720`, merged `#745` + `#747`):

| Scene (quality) | Before (`#745` on `main`) `gpu.water` p50 / p95 | After (`#747`) `gpu.water` p50 / p95 / max | `render.frame` CPU p50 / p95 | Console/page errors |
| --- | --- | --- | --- | ---: |
| `river-noon` (`low`, 74 samples) | `0.68 / 0.73 ms` | **`0.62 / 0.70 / 0.76 ms`** | `0.39 / 1.92 ms` | `0` |
| `stormy-sea` (`high`, 73 samples) | `1.99 / 2.56 ms` | **`1.15 / 1.25 / 1.25 ms`** | `0.41 / 2.12 ms` | `0` |

   Note: `river-noon` (`low`) single fullscreen passes on the same run (`gpu.atmosphere` `0.58/0.71 ms`, `gpu.sky` `0.62/0.70 ms`, `gpu.tonemap` `0.64/0.77 ms`) indicate `~0.60 ms` Metal 3 idle-clock TBDR floor.

2. **`node tools/bench/gpu-checks/render-water.ts --headless --frames=60`** (`apple · metal-3`):

| Scene | Tier | Baseline (`docs/log/gpu/2026-12-08-render-water.md`) | After (`#747`) `gpu.water` p50 / p95 | Errors |
| --- | --- | --- | --- | ---: |
| `river-bend` | laptop (`1920x1080`) | `1.696 / 1.798 ms` | `1.240 / 1.924 ms` (`n=15`) | `0` |
| `river-bend` | hero (`2560x1440`) | `3.654 / 3.994 ms` | `1.861 / 3.585 ms` (`n=15`) | `0` |
| `stormy-sea` | laptop (`1920x1080`) | `2.323 / 2.457 ms` | **`0.842 / 1.350 ms`** (`n=15`) | `0` |
| `stormy-sea` | hero (`2560x1440`) | `5.004 / 5.417 ms` | **`1.160 / 1.636 ms`** (`n=15`) | `0` |

## Checks run

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm exec biome check packages/render/src/water/ docs/log/2026-12-08-perf-747-water-gpu-budget.md`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/water/`: PASS (`3/3` files, `14/14` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts`: PASS (`1/1` file, `3/3` tests, `1.29 s`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts src/frame/hifi.browser.test.ts`: PASS (`2/2` files, `7/7` tests, `1.64 s`)
