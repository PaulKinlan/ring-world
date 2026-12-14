# Session Log — 2026-12-14: Eliminate ThermalColumn Allocations & Cache Sector Feature Lookups (`#6090`)

- **Issue:** `#6090` (`perf(sim): eliminate ThermalColumn allocations and cache sector feature lookups to cut flight cell-boundary p95 spikes`)
- **Branch:** `antigravity/perf-6090-thermals-soa-cache`
- **Owned scope:** `packages/sim/src/thermals/**` + `docs/log/2026-12-14-perf-6090-thermals-soa-cache.md`

## Problem & Root Cause

Baseline profiling (`packages/sim/src/sim-tick.bench.ts` on `origin/main@0ada1c78c`) showed `thermals` spiking on `cell-boundary-crossing` (`64 m` tile advance per tick):

- `maybeRefreshColumns` (`packages/sim/src/thermals/system.ts`) ran `collectThermalColumns(..., 1_500)` every `250 m` (~4 ticks), calling `featuresNear(ctx, pos, 1_500)` synchronously and allocating fresh `{ id, kind, pos: { ts0, s, u, h }, ... }` objects plus template-string `id`s on every refresh (`collectThermalColumns` and `appendRimCascadesWasm`).
- In `cell-boundary-crossing`, `thermals` jumped from `~12–14 us/tick` (`fast-flight-150mps` WASM) to `95.27 us/tick` (WASM) / `97.72 us/tick` (Pure TS), pushing frame `p95` to `647.32 us` (WASM) / `792.12 us` (Pure TS).

## What Changed

1. **Pooled SoA + Reusable `ThermalColumn` Slots (`packages/sim/src/thermals/pool.ts`):**
   - Added `ThermalColumnPool` pairing pre-allocated mutable `ThermalColumn` / `RingPos` wrappers and `(tag, idVal)` key caching with contiguous Structure-of-Arrays typed buffers (`kindCode: Uint8Array`, `ts0/s/u/h/radiusM/heightM/peakLiftMps/conditionScale: Float64Array`).
   - Updated `collectThermalColumns` (`packages/sim/src/thermals/field.ts`) plus `appendRimCascadesWasm` and `packColumnsRange` (`packages/sim/src/thermals/wasm/index.ts`), and moved TS fallback column evaluation (`evaluateThermalColumnsFallback`) + `smoothstep` into `pool.ts` (bringing `field.ts` down to `958 <= 995` LOC), so column collection, O'Neill Option B compaction, WASM packing, and TS fallback evaluation all operate directly via pooled SoA buffers with zero per-refresh column/pos/id heap churn once warm.
   - Guarded SoA evaluation via `TRUSTED_POOL_ARRAYS` (`markTrustedThermalColumnArray`) on internal `ThermalRuntime.columns` so external callers mutating public `ThermalColumn[]` arrays still see live object properties.
2. **Ring-Scoped Bounded Feature Window Cache & Hysteresis (`packages/sim/src/thermals/feature-cache.ts`, `state.ts`, `system.ts`):**
   - Added `ThermalFeatureCache` (bounded MRU of `MAX_THERMAL_FEATURE_WINDOWS = 16` windows, storing only `'peak' | 'ridge' | 'waterfall'` features, `THERMAL_FEATURE_WINDOW_RADIUS_M = 860 m` chosen around the `(R_support + M)^2 / M` optimum to keep queried walk cells well below `@arcward/worldgen`'s `WALK_CACHE_LIMIT = 4096` and cap worst-case single-tick latency `< 1 ms`).
   - Separated feature sub-query support (`THERMAL_FEATURE_SUBQUERY_RADIUS_M = 490 m`, `490 - 128 = 362 > 360 m` max spire/waterfall support) from rim-cascade reach (`1_500 - 128 = 1_372 > 1_080 m` max rim cascade support) with `THERMAL_CACHE_REFRESH_DIST_M = 128 m` hysteresis when `!rt.customFeatureSource`.
   - Invalidated `rt.featureCache` and pooled `rt.columns` cleanly on `ringChanged`, `resetRuntimeState` (`#6076` parity), and `setThermalsFeatureSource`.
3. **Tests (`packages/sim/src/thermals/thermals.test.ts`):**
   - Added in-place pooled slot reuse & O'Neill Option B compaction parity checks (WASM + forced TS fallback).
   - Added 44-step cell-boundary & `s = 0` wrap-seam parity checks against uncached `collectThermalColumns` + `evaluateThermalField`, ring-switch invalidation (`#6076`), and `setThermalsFeatureSource` reset verification.

## Benchmark Comparison (`pnpm --filter @arcward/sim exec vitest bench --run --project "node (bench)" src/sim-tick.bench.ts`)

| Scenario | Metric | Before (`0ada1c78c`) | After (`antigravity/perf-6090-thermals-soa-cache`) | Delta |
|---|---|---:|---:|---:|
| `cell-boundary-crossing` | Pure TS `p95` | `792.12 us` | `622.90 us` | `-21.4%` |
| `cell-boundary-crossing` | WASM `p95` | `647.32 us` | `440.79 us` | `-31.9%` |
| `cell-boundary-crossing` | `thermals` Pure TS | `97.72 us/tick` | `71.54 us/tick` | `-26.8%` |
| `cell-boundary-crossing` | `thermals` WASM | `95.27 us/tick` | `63.44 us/tick` | `-33.4%` |
| `cell-boundary-crossing` | Pure TS / WASM `max` | — | `960.71 us` / `989.25 us` | `< 1.0 ms` |
| `stationary` | Pure TS / WASM `p95` | `905.41 us` / `785.61 us` | `798.31 us` / `734.82 us` | `-11.8%` / `-6.5%` |
| `stationary` | `thermals` TS / WASM | `28.87 us` / `24.47 us` | `21.04 us` / `18.50 us` | `-27.1%` / `-24.4%` |
| `cruise-60mps` | Pure TS / WASM `p95` | `313.72 us` / `137.61 us` | `234.69 us` / `120.15 us` | `-25.2%` / `-12.7%` |
| `cruise-60mps` | `thermals` TS / WASM | `17.37 us` / `13.91 us` | `16.35 us` / `12.91 us` | `-5.9%` / `-7.2%` |
| `fast-flight-150mps` | Pure TS / WASM `p95` | `248.08 us` / `118.40 us` | `191.23 us` / `113.02 us` | `-22.9%` / `-4.5%` |
| `fast-flight-150mps` | `thermals` TS / WASM | `18.83 us` / `12.58 us` | `15.82 us` / `12.39 us` | `-16.0%` / `-1.5%` |

## Checks

- `pnpm exec biome check --write packages/sim/src/thermals/` -> `Checked 15 files` (`0` errors, `0` warnings).
- `pnpm --filter @arcward/sim exec vitest run --project node src/thermals/` -> `3 passed (3)` files, `31 passed (31)` tests.
- Stage 1 off-GPU `pnpm check --strict --browser=none` pending on committed head.
