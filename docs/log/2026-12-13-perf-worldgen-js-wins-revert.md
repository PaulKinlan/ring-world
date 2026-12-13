# Session Log: @arcward/worldgen JS_WINS_REVERT & Bounded WASM Memory (`Refs #5376`)

**Date:** 2026-12-13  
**Author:** `[antigravity gemini-4-hydrogen (light)]`  
**Branch:** `antigravity/perf-worldgen-js-wins-revert`  
**Issue:** `Refs #5376` (Design 70 WASM Lifecycle & Budget Audit)  

## Goal

1. Revert three low-value / pure-TS-competitive WASM kernels in `@arcward/worldgen` (`JS_WINS_REVERT`) to eliminate linear memory footprint, decode/compile overhead, and cold-path regressions without changing external APIs.
2. Add explicit `maxPages` bounds (`0` unbounded growth) to the kept fast WASM kernels in `caves/`, `features/wasm/`, `generators/wasm/`, and `generators/overview-wasm/`.

## Empirical Before / After Measurements

All measurements taken on local Apple Silicon Node `v25.3.0` + `vitest 5.1.1` (`--project node`).

### Reverted Kernels (`JS_WINS_REVERT`)

1. **`probe-waterfall-kernel.wasm`** (`packages/worldgen/src/features/probe-wasm/`, `2/2` pages = `128 KiB/worker`, `640 KiB` desktop RAM across `5` workers):
   - Real-province `collectBlockWaterfalls`: `2.5 us` TS vs `2.8 us` WASM (`0.89x`, WASM slower due to chunk `.subarray().set()` copy overhead); synthetic `n=4096` batch saved only `0.049 ms` (`0.17%` of `sectorFeatures`).
   - Action: Deleted `packages/worldgen/src/features/probe-wasm/` (`build.ts`, `bytes.ts`, `index.ts`, `probe-waterfall-kernel.wat`, `probe-waterfall-kernel.wasm`, `probe-waterfall.test.ts`) and simplified `collectBlockWaterfalls` in `packages/worldgen/src/features/probe.ts` directly to pure TypeScript.

2. **`walk-base5-kernel.wasm`** (`packages/worldgen/src/features/walk-wasm/`, `2/unbounded` pages = `128 KiB/worker`, `640 KiB` desktop RAM across `5` workers):
   - Isolated ABBA comparison (`presets.great`):
     - `evalBase5` (`4000x`): `7.300 ms` TS vs `5.945 ms` WASM (`1.23x`, `< 1.25x` threshold; saves `0.34 us/call`).
     - `probeStandableInSet` (`2000x` carved region): `12.288 ms` TS vs `10.482 ms` WASM (`1.17x`, `< 1.25x` threshold).
     - `featuresNear` (`100x`): `0.359 ms` TS vs `0.361 ms` WASM (`1.00x`, zero net speedup; bench warm `0.90x` due to lazy compile + FFI/band overhead).
   - Post-revert `features.test.ts` (`--project node`):
     - `sectorFeatures (small sec(6,0))`: `warmWater=0.86 ms` (`coldWater=26.00 ms`, budget `30 ms`)
     - `sectorFeatures (great sec(41454,-58))`: `warmWater=4.98 ms` (`coldWater=8.00 ms`, budget `30 ms`)
     - `featuresNear warm`: `1.653 us` (budget `20 us`, improved vs `1.754 us` pre-revert).
   - Action: Deleted `packages/worldgen/src/features/walk-wasm/` (`build.ts`, `bytes.ts`, `index.ts`, `walk-base5-kernel.wat`, `walk-base5-kernel.wasm`), simplified `probeStandableInSet` in `packages/worldgen/src/features/walk-probe.ts`, and kept pure-TS `CarveSet` parity tests in `packages/worldgen/src/features/walk-probe.test.ts`.

3. **`transit-kernel.wasm`** (`packages/worldgen/src/transit/wasm/`, `16/unbounded` pages = `1,024 KiB/worker`, `5,120 KiB` desktop RAM across `5` workers):
   - Rare on-demand A* query (`findTransitRoute` orbital single): `2.217 ms` TS vs `0.780 ms` WASM (`2.84x` in ABBA; `measureBudget` TS `0.7359 ms` orbital, `0.0608 ms` tuned, `0.1683 ms` great, all well below the `1.0 ms` budget).
   - Per Design 70 ruling (`#13939`), `5 MiB` desktop linear memory for a rare on-demand route query saving `< 1.5 ms` violates the WASM memory-vs-speedup budget.
   - Action: Deleted `packages/worldgen/src/transit/wasm/` and `packages/worldgen/src/transit/wasm.test.ts`; simplified `packages/worldgen/src/transit/route.ts` and `packages/worldgen/src/transit/transit.test.ts`.

### Kept Fast Kernels — Explicit `maxPages` Bounds Added

All rebuilt cleanly via `/opt/homebrew/bin/wat2wasm` + sibling `build.ts --check` (`<= 4,096 B` cap preserved):

| Kernel | Bytes | Memory (Before -> After) | Speedup vs Pure TS (Post-Edit Node Run) |
| --- | --- | --- | --- |
| `features/wasm/features-grid-kernel.wasm` | `3,544 B` | `5/unb -> 5/5` (`320 KiB`) | `0.107 ms` (`2.20x` grid `38x39`) |
| `features/wasm/features-probe-kernel.wasm` | `4,075 B` | `1/unb -> 1/1` (`64 KiB`) | `0.087 ms` (`2.71x` vista24), `0.296 ms` (`1.99x` snap64) |
| `generators/wasm/oneill-kernel.wasm` | `3,391 B` | `3/unb -> 3/3` (`192 KiB`) | `0.287 ms` habitat (`44.1x`), `0.292 ms` banded (`44.3x`) |
| `generators/overview-wasm/cylinder-overview-kernel.wasm` | `3,875 B` | `6/unb -> 6/6` (`384 KiB`) | `5.90 ms` habitat (`59.6x`), `3.65 ms` banded (`56.6x`), `9.12 ms` topopolis (`41.2x`) |
| `caves/wasm/caves-kernel.wasm` | `2,588 B` | `2/unb -> 2/256` (`128 KiB .. 16 MiB`, matches `MAX_WASM_OUTPUT_BYTES`) | `0.306 ms` (`2.95x` `18^3` chunk) |

### Worldgen WASM Footprint Delta

- **Kernel count:** `71 -> 68` (`-3` kernels)
- **Committed initial pages (`packages/worldgen/src`):** `362 -> 342` (`-20` pages = `-1,280 KiB/worker` = **`-6,400 KiB` (`-6.25 MiB`) desktop RAM** across main + 4 workers)
- **Unbounded (`maxPages == null`) worldgen kernels:** `38 -> 31` (`-7` unbounded declarations eliminated across reverted + bounded kernels)

## Verification

- Rebuilt `.wasm` and regenerated `bytes.ts` (`--check` passed) for `features/wasm`, `generators/wasm`, `generators/overview-wasm`, and `caves/wasm`.
- Full `@arcward/worldgen` Node suite (`vitest run --project node`) + `TURBO_FORCE=true pnpm check --strict --browser=none` run after final edits (Chromium browser tests deferred to `[chromium-slot]` queue).
