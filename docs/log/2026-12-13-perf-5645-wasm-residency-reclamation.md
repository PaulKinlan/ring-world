# Performance & WASM Residency Log — `#5645` (`perf-wasm-residency-and-consolidation`)

- **Date:** 2026-12-13
- **Issue:** `#5645` (`Refs #5376`, `docs/tasks/perf-wasm-residency-and-consolidation.md`)
- **Branch:** `antigravity/perf-5645-wasm-residency-reclamation`
- **Baseline:** `origin/main` (`1fa206483`, empirical audit `docs/reviews/2026-12-13-wasm-residency-and-benchmark-coverage-audit.md`)

---

## 1. Summary of Reclaimed Linear RAM & Boot Overhead

| Optimization Group | Desktop Linear RAM Reclaimed (Steady-State Idle) | Mobile Linear RAM Reclaimed (Steady-State Idle) | Notes |
| --- | ---: | ---: | --- |
| `worldgen/water/carve/wasm` (`96 pg × 6` desktop / `× 3` mobile) | **36.00 MiB** | **18.00 MiB** | `disposeCarveWasmInstance()` + `250 ms` `unref?.()` idle release; `hasWaterCarveWasmRuntime()` checks `Module` without allocating 96 pages |
| `worldgen/life/placement/wasm/pass2-batch` (`5` kernels: `16→14, 13, 13, 3, 8` pg × `4` wg) | **13.25 MiB** | **3.31 MiB** | `disposePass2BatchWasmInstances()` + `1000 ms` `unref?.()` idle release (`51 pg × 4` idle -> `0`; also `-512 KiB` desktop / `-128 KiB` mobile peak from `pass2-prep-prov` `16 → 14` pages) |
| `worldgen/overview/plants/wasm` (`12 pg × 4` / `× 1`) | **3.00 MiB** | **0.75 MiB** | `disposeOverviewPlantsWasmInstance()` + `250 ms` idle release; `isOverviewPlantsWasmAvailable()` checks `Module` only |
| `worldgen/ecology/init-wasm` (`6 pg × 5` / `× 2`) | **1.88 MiB** | **0.75 MiB** | `disposeEcologyInitWasmInstance()` + `250 ms` idle release; `isEcologyInitWasmAvailable()` checks `Module` only |
| `render/world-markings` (`22 pg × 1`) | **1.38 MiB** | **1.38 MiB** | `disposeWorldMarkingsWasmInstance()` + `250 ms` idle release; `resetWorldMarkingsWasmCacheForTests()` clears `Module` + `Instance` |
| `render/models/glb-wasm` (`16 pg × 1`) | **1.00 MiB** | **1.00 MiB** | `disposeGlbWasmInstance()` + `250 ms` idle release; `isGlbWasmSupported()` checks `Module` without allocating 16 pages |
| `render/inscriptions` (`8 pg × 1`) | **0.50 MiB** | **0.50 MiB** | `disposeInscriptionsWasmInstance()` + `250 ms` idle release; `hasAtlasWasmRuntime()` checks `Module` only |
| `worldgen/features/probe-wasm` (`2 pg × 5` / `× 2`) | **0.63 MiB** | **0.25 MiB** | `disposeProbeWaterfallWasmInstance()` + `250 ms` idle release; `isProbeWaterfallWasmAvailable()` checks `Module` only |
| **TOTAL Steady-State Idle Reclaimed** | **57.63 MiB** | **25.94 MiB** | Exceeds `>= 45 MiB` desktop / `>= 20 MiB` mobile targets with `0-ULP` parity preserved |

- **Shipped eager top-level base64 decoders eliminated:** **`6 → 0`**
  1. `packages/render/src/migration-flocks/wasm/runtime.ts`
  2. `packages/audio/src/stings/wasm/index.ts`
  3. `packages/sim/src/artifacts/wasm/runtime.ts`
  4. `packages/sim/src/atlas/wasm/runtime.ts`
  5. `packages/sim/src/coriolis-hops/wasm/runtime.ts`
  6. `packages/sim/src/echo-stones/wasm/runtime.ts`
  - Converted top-level `B64_LUT` and `DECODED_WASM_BYTES` initialization to lazy getters; replaced eager decoded-byte `*.length` checks with exact RFC 4648 base64 string-length arithmetic (`O(1)`).
  - Also made `B64_LUT` lazy in `packages/worldgen/src/life/placement/wasm/pass2-batch/runtime.ts`.

---

## 2. Bounded `maxPages` & Binary Budgets

All modified `.wat` binaries pass `node build.ts --check`, contain `0` external imports, and remain strictly `<= 4,096 B`:

| Module | `memory` (`init` -> `init max`) | `.wasm` Size (`B`) |
| --- | --- | ---: |
| `worldgen/overview/plants/wasm/plants-kernel.wat` | `12` -> `12 4096` | 1,945 |
| `render/world-markings/wasm/atlas-kernel.wat` | `22` -> `22 22` | 3,685 |
| `render/inscriptions/wasm/atlas-kernel.wat` | `8` -> `8 8` | 1,585 |
| `worldgen/life/placement/wasm/pass2-batch/pass2-prep-prov.wat` | `16` -> `14 14` | 3,491 |
| `worldgen/life/placement/wasm/pass2-batch/pass2-noise-single.wat` | `13` -> `13 13` | 3,819 |
| `worldgen/life/placement/wasm/pass2-batch/pass2-noise-dual.wat` | `13` -> `13 13` | 4,084 |
| `worldgen/life/placement/wasm/pass2-batch/pass2-gully.wat` | `3` -> `3 3` | 3,541 |
| `worldgen/life/placement/wasm/pass2-batch/pass2-filter-emit.wat` | `8` -> `8 8` | 4,014 |

(Existing bounded modules kept intact: `carve-kernel.wat` `96 512`, `ecology-init-kernel.wat` `6 8`, `probe-waterfall-kernel.wat` `2 2`, `glb-kernel.wat` `16 16`.)

---

## 3. Empirical Micro-Kernel ROI Measurements (Design 70)

Paired `ABBAABBA` Node microbenchmarks comparing pure TypeScript vs. WASM before deciding lifecycle strategy:

- **`probe-waterfall-kernel` (`packages/worldgen/src/features/probe-wasm/`):**
  - `N = 512`: TS `0.66 us` vs WASM `0.74 us` (`0.89×`)
  - `N = 2048`: TS `4.46 us` vs WASM `2.55 us` (`1.75×`)
  - `N = 4096`: TS `9.66 us` vs WASM `5.56 us` (`1.74×`; Vitest `measureBudget` observed `ts=0.0597ms -> wasm=0.0113ms`, `5.29×` normalized)
  - Verdict: Keep `(memory 2 2)` (`230 B` code, tests assert `131,072 B` runtime buffer) as `ephemeral/disposable` with `250 ms` idle release + `isProbeWaterfallWasmAvailable()` checking `Module` only (`0.63 MiB` desktop idle reclaimed -> `0`).
- **`glb-wasm` (`packages/render/src/models/glb-wasm.ts`):**
  - `glb-unpack` (`V = 4096`): TS `62.08 us` vs WASM `32.99 us` (`1.88×`, `N_amortize ≈ 2` asset loads)
  - `plinth-1` `measureBudget`: `raw=0.079 ms`, `norm=0.033 ms` (`<= 8.0 ms` budget)
  - Verdict: Keep WASM kernel and make `ephemeral/disposable` (`disposeGlbWasmInstance()` + `250 ms` idle release, reclaiming `1.00 MiB` after asset loads).

---

## 4. Verification Summary

- Targeted Node Vitest WASM suites (`20` test files, `74` tests):
  - `@arcward/worldgen`: `6 passed (6)`, `26 tests passed` (`water/carve/wasm/wasm.test.ts`, `overview/plants/wasm.test.ts`, `overview/plants/wasm/wasm.test.ts`, `ecology/init-wasm/wasm.test.ts`, `life/placement/wasm/pass2-batch/wasm.test.ts`, `features/probe-wasm/probe-waterfall.test.ts`)
  - `@arcward/render`: `4 passed (4)`, `21 tests passed` (`models/glb-wasm.test.ts`, `world-markings/wasm.test.ts`, `inscriptions/wasm.test.ts`, `migration-flocks/wasm/wasm.test.ts`)
  - `@arcward/sim`: `8 passed (8)`, `21 tests passed` (`artifacts/{wasm,wasm/lazy}.test.ts`, `atlas/{wasm,wasm/lazy}.test.ts`, `coriolis-hops/{wasm,wasm/lazy}.test.ts`, `echo-stones/{wasm,wasm/lazy}.test.ts`)
  - `@arcward/audio`: `2 passed (2)`, `6 tests passed` (`stings/{wasm,wasm/lazy}.test.ts`)
- Key hot-path latency spot checks (no regression):
  - `prepareProvince(106x106)`: `0.041 ms` WASM vs `0.693 ms` TS (`16.98×`)
  - `pass2-batch` 5-preset golden forests: `0.901 ms/tile` raw, `0.531 ms` normalized (budget `2 ms`)
  - `applyOverviewPlants` (`16384x32`): `14.42 ms` WASM vs `20.78 ms` TS (`1.44×`)
  - `ecology-init` `tuned`: `30.37 ms` WASM vs `195.81 ms` TS (`6.45×`)
