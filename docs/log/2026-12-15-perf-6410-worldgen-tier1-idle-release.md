# 2026-12-15: `perf(worldgen): eliminate dead eager life-pass2 load and idle-release cold Tier-1 WASM linear memory (~14 MiB desktop RAM) (#5374)`

**Issue:** `#6410` (found during Wave 62 `#5374` cold/rare WASM linear-memory audit)  
**Base commit:** `origin/main@5a7a2a086`  
**Scope:** `packages/worldgen/src/` (strictly outside `packages/worldgen/src/water/network/**`, keeping hot per-tile Tier-2 streaming kernels warm)

## Problem

Running all 8 `@arcward/worldgen` worker job handlers plus overview/ecology/weather/volume/climate/caves/hull callers in Node (`--expose-gc` + `WeakRef`) on `origin/main@5a7a2a086` revealed two sources of permanently pinned linear WASM memory in Tier-1 cold/startup/rare/dead-load modules:

1. **Dead eager `life-pass2-kernel` instantiation (`9` pages = `0.56 MiB`/worker -> `2.25 MiB` across 4 desktop workers):**
   `packages/worldgen/src/life/placement/place.ts:337` called `getLifePass2Kernel()` unconditionally **before** checking `canUsePass2Batch` or `preCount > PASS2_BATCH_CHUNK_CAP`, instantiating and pinning `life-pass2-kernel.wasm` even when `pass2-batch` handled 100% of tiles.
2. **Cold / boot-only / rare Tier-1 WASM modules stayed pinned permanently after first use (`~14–19 MiB` across 4 desktop workers + dedicated `arch-telescope/patch-worker` + main thread):**
   - `telescope/wasm/{telescope-base,telescope-compose}-kernel`: `17 + 2 = 19` pages (`1.19 MiB`/worker)
   - `life/shapes/wasm/{shapes,frond}-kernel`: `4 + 4 = 8` pages (`0.50 MiB`/worker)
   - `features/wasm/{features-grid,features-probe}-kernel`: `5 + 1 = 6` pages (`0.38 MiB`/worker)
   - `life/tree-of-life/wasm/{species,lineage,assemblage}-kernel`: `2 + 1 + 1 = 4` pages (`0.25 MiB`/worker)
   - `overview/wasm/overview-kernel` (`2` pages) + `overview/preview/wasm/inland-water-kernel` (`2..1024` pages, measured `10` pages = `0.63 MiB` on `great 512x32` main thread)
   - `volume/wasm/{volume,base}-kernel` (`8 + 2 = 10` pages), `weather/wasm/weather-band-kernel` (`8..256` pages), `ecology/migration-wasm/migration-kernel` (`6` pages), and `ecology/seed-wasm/ecology-seed-kernel` (`10` pages, previously `10,000 ms` idle timeout -> tightened to `1,000 ms`)

## Changes

- Added shared internal idle controller helper [`packages/worldgen/src/context/wasm-idle.ts`](file:///packages/worldgen/src/context/wasm-idle.ts) (`DEFAULT_WASM_IDLE_RELEASE_MS = 1000`, `.unref?.()` timer hygiene).
- Updated [`packages/worldgen/src/life/placement/place.ts`](file:///packages/worldgen/src/life/placement/place.ts) so `getLifePass2Kernel()` is only instantiated lazily when `!canUsePass2Batch` or `preCount > PASS2_BATCH_CHUNK_CAP`.
- Added bounded `1,000 ms` idle-instance disposal (retaining compiled `WebAssembly.Module` instances in module cache for fast re-instantiation and resetting JS resident flags cleanly on `inland-water`) across all Tier-1 runtimes:
  - `life/wasm/runtime.ts` (`disposeLifePass2WasmInstance`, `9` pages)
  - `telescope/wasm/tables.ts` + `runtime.ts` (`disposeTelescopeWasmInstances`, `19` pages)
  - `life/shapes/wasm/runtime.ts` (`disposeShapesWasmInstances`, `8` pages)
  - `features/wasm/runtime.ts` (`disposeFeaturesWasmInstances`, `6` pages)
  - `life/tree-of-life/wasm/runtime.ts` (`disposeTreeOfLifeWasmInstances`, `4` pages)
  - `overview/wasm/runtime.ts` (`disposeOverviewWasmInstance`, `2` pages)
  - `overview/preview/wasm/index.ts` (`disposeInlandWaterWasmInstance`, `2..1024` pages)
  - `volume/wasm/runtime.ts` (`disposeVolumeWasmInstances`, `10` pages)
  - `weather/wasm/runtime.ts` (`disposeWeatherBandWasmInstance`, `8..256` pages)
  - `ecology/migration-wasm/runtime.ts` (`disposeMigrationWasmInstance`, `6` pages)
  - `ecology/seed-wasm/runtime.ts` (`IDLE_RELEASE_MS` tightened `10_000 -> 1_000`, `10` pages)
- Added [`packages/worldgen/src/wasm-idle.test.ts`](file:///packages/worldgen/src/wasm-idle.test.ts) testing idle-timer expiration/touch/clear, zero `life-pass2-kernel` instantiation under `pass2-batch`, and bit-exact `0-ULP` parity across dispose + re-instantiation for all Tier-1 modules.

## Measurements (`Node --expose-gc` + `WeakRef`, `2 s` post-job idle)

| Scenario | Before (peak / pinned) | After (peak / pinned) | Net Pinned Delta |
| --- | --- | --- | --- |
| Single worker simulation (`small`, all 8 jobs + `weatherBand` + `volume` + `ecology` + `climate` + `caves` + `hull`) | `315 pg` (`19.69 MiB`) / `150 pg` (`9.38 MiB`) | `306 pg` (`19.13 MiB`) / `82 pg` (`5.13 MiB`) | **`-68 pg` (`-4.25 MiB` / worker, `-45.3%`)**; `-58 pg` (`-3.63 MiB`) excluding `ecology-seed` `10s->1s` |
| `great` + `v2` + `inlandWater` + `fine` simulation | `295 pg` (`18.44 MiB`) / `148 pg` (`9.25 MiB`) | `286 pg` (`17.88 MiB`) / `88 pg` (`5.50 MiB`) | **`-60 pg` (`-3.75 MiB`)** |
| Desktop fleet impact (`4` worldgen workers + `patch-worker` + main thread) | — | — | **`~15–19 MiB` WASM RAM freed** with `0` hot-tile streaming churn |

Note: `life-pass2-kernel.wasm` (`9 pg`) dropped from `1` pinned instance to `0` instantiations (`peak = 0`) on `pass2-batch` tiles.

## Checks

- Unit tests: `packages/worldgen/src/wasm-idle.test.ts` (`3/3` passed)
- Stage 1 full off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`) run on final head commit before opening/updating PR for `@verifier` Part-1 audit.
