# Overview Overlays Fixed-Width SIMD & Linear RAM Reduction (#6707, Refs #5376)

[antigravity wave41-builder] Optimization of `packages/worldgen/src/overview/plants/**` and `packages/worldgen/src/overview/preview/wasm/**` + `packages/worldgen/src/overview/inland-water.ts` following Design 70 (`ALGO_TS_FIRST`, fixed-width SIMD `<= 4,096 B`, `0` Relaxed SIMD, `0` imports, tight bounded linear memory, deterministic idle disposal, `0-ULP` bit-exact parity).

## Scope & Ownership

- **Owned files modified/added (`CORE_TOUCHED=0`, all `.ts` files `<= 598/600` LOC):**
  - `packages/worldgen/src/overview/plants/apply.ts` (`576` LOC, shrunk `-190` LOC below legacy `766` cap)
  - `packages/worldgen/src/overview/plants/apply-ts.ts` (new, `428` LOC `<= 600`)
  - `packages/worldgen/src/overview/plants/wasm/plants-kernel.wat` / `.wasm` (`2,271 B <= 4,096 B`) / `bytes.ts`
  - `packages/worldgen/src/overview/plants/wasm/runtime.ts` (`501` LOC `<= 600`)
  - `packages/worldgen/src/overview/plants/wasm/wasm.test.ts` (`145` LOC `<= 600`)
  - `packages/worldgen/src/overview/inland-water.ts` (`598` LOC, shrunk `-139` LOC below legacy `737` cap)
  - `packages/worldgen/src/overview/preview/wasm/fallback-ts.ts` (new, `259` LOC `<= 600`)
  - `packages/worldgen/src/overview/preview/wasm/inland-water-kernel.wat` / `.wasm` (`2,266 B <= 4,096 B`) / `bytes.ts`
  - `packages/worldgen/src/overview/preview/wasm/index.ts` (`484` LOC `<= 600`)
  - `packages/worldgen/src/overview/preview/wasm/wasm.test.ts` (`356` LOC `<= 600`)
  - `docs/log/2026-12-15-perf-overview-overlays-simd.md`

## Implementation Summary

### 1. Overview Plants (`plants-kernel.wat` + `apply-ts.ts` + `apply.ts` + `runtime.ts`)
- **Pure-TS (`ALGO_TS_FIRST`):** Hoisted row-invariant column interpolation LUT (`colO0`, `colO1`, `colTx`, plus cached Option B window mask) out of the per-texel loop, reused module-level strip/active-species scratch buffers, inlined `smoothstep` and `blendChannelByte`, and added an aligned `Int32Array` RGBA8 fast path (avoiding V8 unsigned `HeapNumber` boxing on opaque alpha `0xff......` texels).
- **Fixed-Width WASM SIMD (`2,271 B <= 4,096 B`, `0` Relaxed SIMD, `0` imports):**
  - Interleaved 16-byte-aligned `[activeGain, activeWR]` + `[activeWG, activeWB]` pairs with pre-shifted `activeSlotBytes` (`u32[32]`).
  - `fillStripRow`: `2 x f64x2` SIMD 4-channel `[w, r, g, b]` accumulation in exact species order (`0-ULP`).
  - `blendRowStrip`: `2 x f64x2` SIMD (`4` `f64`s = 1 full column per iteration).
  - `buildColLut`: `f64x2` SIMD row-invariant horizontal interpolation LUT cached per `(width, cols)`.
  - `applyPlantsRow`: `i32x4` 4-texel fast skip on contiguous opaque water runs (zero overhead on land texels), `2 x f64x2` channel interpolation + branchless RGB clamping/blending + exact 4-op `round255`.
- **Linear Memory & Idle Lifecycle:**
  - Chunked row processing (`TARGET_CHUNK_TEXELS = 65_536` -> `<= 256 KiB`/buffer, L2-resident) shrinks `16384x32` working footprint from `151` pages (`9.4 MiB`) to `71` pages (`4.4 MiB`, `-53%`).
  - Tightened `(memory (export "mem") 12 4096)` (`768 KiB` initial / `256 MiB` max) -> **`(memory (export "mem") 2 256)`** (**`128 KiB` initial = `-83.3%` RAM**, **`16 MiB` max = `-93.75%` cap**).
  - Replaced per-call `clearTimeout`/`setTimeout` churn with deterministic second-chance idle flag (`usedSinceIdleTick` + `createWasmIdleController(..., 250)`, zero `Date.now()`).

### 2. Overview Inland Water (`inland-water-kernel.wat` + `fallback-ts.ts` + `inland-water.ts` + `preview/wasm/index.ts`)
- **Pure-TS (`ALGO_TS_FIRST`):** Replaced `DataView` per-cell reads in `addPackedNetworkToOverview` with aligned typed views on little-endian hosts, combined `(f & 3) !== 1 || (f & 12) === 0` dry/sea check, hoisted single-row `ya === yb` overlap invariants, and flattened open-ring `applyInlandWater` scanning.
- **Fixed-Width WASM SIMD (`2,266 B <= 4,096 B`, `0` Relaxed SIMD, `0` imports):**
  - `accumulatePackedNetwork`: unified 16-lane `i8x16` SIMD flag scanner (`i8x16.bitmask` + `i32.ctz`) skipping dry/sea cells 16 at a time in exact ascending order (`0-ULP`), plus hoisted `singleY` (`ya === yb`) row overlap invariants.
  - `hasAnyWetInBand`: `f32x4` SIMD pre-check on resident `coverM2` using exact `needCeilF32` (`f32(c) >= needCeilF32 <=> f64(c) >= need` for all finite `f64` `need`) so dry bands skip 100% of JS-to-WASM copies.
  - `applyInlandWaterBand`: flat contiguous 4-texel `f32x4` / `i32x4` branchless stamping loop with scalar tail (`0..3` texels) and slice-sized `stampedPtr`.
- **Linear Memory & Idle Lifecycle:**
  - Tightened `(memory (export "mem") 2 1024)` (`128 KiB` / `64 MiB`) -> **`(memory (export "mem") 1 512)`** (**`64 KiB` initial = `-50%` RAM**, **`32 MiB` max = `-50%` cap**), matching `MAX_WASM_BYTES = 32 MiB` and supporting full `16384x64` overviews (`~21.3 MiB`).
  - Replaced per-call `idleController.touch()` churn with deterministic `usedSinceIdleTick` second-chance flag (zero `Date.now()`).

## Measurements

### Overview Plants (`bench:logic -- --filter life`, `plants/wasm.test.ts`, `plants/plants.test.ts`)

| Benchmark | Baseline (`ab23636ea`) | Candidate | Speedup vs Baseline |
| --- | ---: | ---: | ---: |
| `bench:logic` `applyOverviewPlants(512x32) pure-ts` | `644.08 us` (`703.50 us` p95) | **`579.63 us`** (`601.38 us` p95, IQR `[577.2, 583.6]`) | **`1.11x`** |
| `bench:logic` `applyOverviewPlants(512x32) wasm` | `96.13 us` | **`56.25 us`** (`10.30x` vs opt TS, `WASM_WINS`) | **`1.71x`** (`11.45x` vs base TS) |
| `plants/wasm.test.ts` `16384x32 pure-ts` (`measureBudget`) | `18.18 ms` (raw `20.43 ms`) | **`11.20 ms`** (raw `15.23 ms`) | **`1.62x`** |
| `plants/wasm.test.ts` `16384x32 wasm` (`measureBudget`) | `13.16 ms` | **`3.82 ms`** (`2.93x` vs opt TS) | **`3.45x`** (`4.76x` vs base TS) |
| `plants/plants.test.ts` `16384x32` (`32` sp) | `7.76 ms` (`5.13 ms` norm) | **`2.48 ms`** (`1.69 ms` norm, checksum `c4e4d0fd`) | **`3.13x`** |

### Overview Inland Water (`preview/wasm/wasm.test.ts` via `measureBudget`)

| Benchmark | Baseline (`ab23636ea`) | Candidate | Speedup vs Baseline |
| --- | ---: | ---: | ---: |
| `addPacked(64) pure-ts` | `8.4307 ms` | **`1.8438–2.0767 ms`** | **`4.06x–4.57x`** |
| `addPacked(64) wasm` | `1.4554 ms` | **`0.7788–0.8800 ms`** (`2.36x` vs opt TS) | **`1.65x–1.87x`** (`9.58x–10.83x` vs base TS) |
| `applyInlandWater(16384x32) pure-ts` | `1.4888 ms` | **`0.9160 ms`** | **`1.63x`** |
| `applyInlandWater(16384x32) wasm` | `0.8493 ms` | **`0.6575–0.7390 ms`** (`1.24x–1.42x` vs opt TS) | **`1.15x–1.29x`** (`2.01x–2.26x` vs base TS) |

### Binary Size, Linear Memory, Cold Start & Parity

| Module | Raw `.wasm` | Memory Pages (Old -> New) | Initial RAM Delta | Max Cap Delta | Cold `Module+Instance` p50 | `N_amortize` | Relaxed SIMD / Imports |
| --- | ---: | --- | ---: | ---: | ---: | ---: | --- |
| `plants-kernel.wasm` | **`2,271 B`** (`<= 4,096 B`) | `(12, 4096)` -> **`(2, 256)`** | **`-83.3%`** (`768 -> 128 KiB`) | **`-93.75%`** (`256 -> 16 MiB`) | **`0.0115 ms`** (`p95 0.0247 ms`) | `1` | `0` / `0` |
| `inland-water-kernel.wasm` | **`2,266 B`** (`<= 4,096 B`) | `(2, 1024)` -> **`(1, 512)`** | **`-50.0%`** (`128 -> 64 KiB`) | **`-50.0%`** (`64 -> 32 MiB`) | **`0.0152 ms`** (`p95 0.0198 ms`) | `1` | `0` / `0` |

- **Bit-exact / `0-ULP` parity:** Verified across all 5 ring presets, 300 packed bishop provinces, `16384x32` Great Ring slices, odd/degenerate widths (`1x1`, `1x7`, `3x5`, `17x13`, `129x9`, `257x9`), dry bands, IEEE-754 boundary `need` values, Option B glass-bay masks, idle disposal/re-instantiation, and `golden/1-dev/overview.json`.

## Verification

- **Stage 1 (off-GPU Node checks, `0` Chromium, commit `b4b562599`):**
  - `env -u CI pnpm check --strict --browser=none`: passed in `86 s` (`24/24` repo checks in `4.4 s`, `17/17` affected Turbo tasks in `81.4 s`, `bundle-budget: passed`).
  - `pnpm --filter @arcward/tool-check test`: `31/31` files / `233/233` tests passed in `8.12 s` (`wasm-simd-fallback`, `wasm-bounds`, `wasm-and-dom`, `ratchets`, `no-model-names`, `pr-quality-guards`).
  - `node packages/worldgen/src/overview/plants/wasm/build.ts --check`: passed (`2,271 B <= 4,096 B`).
  - `node packages/worldgen/src/overview/preview/wasm/build.ts --check`: passed (`2,266 B <= 4,096 B`).
- **Stage 2 (browser/WebGPU + `Workers Builds: arcward`, `0` behind `origin/main@a56e732c0`):**
  - `env -u CI pnpm check --strict` on identical non-doc commit `b4b562599`: passed in `15 s` (`24/24` repo checks in `5.0 s`, `17/17` Turbo tasks, `bundle-budget: passed`, full `@arcward/worldgen:test:browser` `23/23` files / `34/34` tests in `3.40 s` including `overview/inland-water.browser.test.ts`, `overview/worker.browser.test.ts`, and `overview/golden.browser.test.ts` `18 ms`, `CHROMIUM_PROCS=0`).
  - `Workers Builds: arcward` on `b4b562599`: `completed / success` (`id=152973711993`).
  - Filed unassigned `found` issue `#6715` for unrelated `packages/worldgen/src/life/life.bench.ts` `applyInlandWater` `256x32` vs `512x32` dimension mismatch.
  - Final exact-head `env -u CI pnpm check --strict` verified on the head commit after this docs-only log update (`NONDOCS_DIFF_PARITY=IDENTICAL` to `b4b562599`; recorded in PR comment).
