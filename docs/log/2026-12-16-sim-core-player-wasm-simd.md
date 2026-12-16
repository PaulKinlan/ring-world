# 2026-12-16 — `@arcward/sim` Core/Player/Water/Artifacts/Echo-Stones WASM SIMD + Idle Disposal (#6801)

## Summary

Vectorized five 60 Hz `@arcward/sim` WebAssembly kernels (`player/capsule`, `water`, `core/core-math`, `artifacts`, `echo-stones`) using fixed-width 128-bit WebAssembly SIMD (`f64x2`, `v128`, `i64x2`) with zero Relaxed SIMD opcodes, zero host imports, static 1-page linear memory (`1/1`, zero `memory.grow`), and `<= 4,096 B` compiled `.wasm` sizes. Added `1,000 ms` `.unref()` bounded idle instance disposal (`dispose*WasmInstance()`, clearing any pending idle timer on explicit dispose, zero `Date.now()`) retaining only compiled `WebAssembly.Module` objects (`320 KiB` total live linear memory -> `0 B` idle). Split `artifacts/wasm/{fallback-ts,types}.ts` and `echo-stones/wasm/fallback-ts.ts` so every touched `.ts` file stays `<= 600` LOC.

## Scope (Strict `owns`)

- `packages/sim/src/player/{wasm.ts,wasm.test.ts,wasm/*}`
- `packages/sim/src/water/wasm/{water-kernel.wat,.wasm,bytes.ts,index.ts,wasm.test.ts}`
- `packages/sim/src/core/wasm/{core-math-kernel.wat,.wasm,bytes.ts,runtime.ts,wasm.test.ts}`
- `packages/sim/src/artifacts/{wasm.test.ts,wasm/*}`
- `packages/sim/src/echo-stones/{wasm.test.ts,wasm/*}`
- `docs/log/2026-12-16-sim-core-player-wasm-simd.md`

## Kernel Measurements

Measured via each module's `build.ts`, `build.ts --check`, and `wasm-objdump -d`:

| Module | Before Bytes | After Bytes | Budget (`<= 4,096 B`) | Fixed-Width SIMD Ops | Relaxed SIMD | Memory Pages (`min`/`max`) | Idle Disposal (`1,000 ms`) |
| --- | ---: | ---: | --- | ---: | ---: | --- | --- |
| `sim/player` (`capsule-kernel.wasm`) | 2,928 B | 2,915 B | Pass | 45 | 0 | 1 / 1 | `disposeCapsuleWasmInstance()` (`64 KiB -> 0 B`) |
| `sim/water` (`water-kernel.wasm`) | 2,678 B | 3,159 B | Pass | 52 | 0 | 1 / 1 | `disposeWaterWasmInstance()` (`64 KiB -> 0 B`) |
| `sim/core` (`core-math-kernel.wasm`) | 2,631 B | 2,865 B | Pass | 28 | 0 | 1 / 1 | `disposeCoreMathWasmInstance()` (`64 KiB -> 0 B`) |
| `sim/artifacts` (`artifacts-kernel.wasm`) | 2,899 B | 3,363 B | Pass | 25 | 0 | 1 / 1 | `disposeArtifactsWasmInstance()` (`64 KiB -> 0 B`) |
| `sim/echo-stones` (`echo-stones-kernel.wasm`) | 1,829 B | 2,820 B | Pass | 28 | 0 | 1 / 1 | `disposeEchoStonesWasmInstance()` (`64 KiB -> 0 B`) |

### SIMD Techniques Applied

- **`player/capsule-kernel.wat`**: `f64x2` vector projection/slide updates in `$slide_vec`, paired `[nx, ny] / len` normalization in `$normalise_into`, 2-lane velocity/displacement updates in `$begin_step_inner`, and `f64x2` rebase bounds/origin updates in `$maybe_rebase` (`-13 B` binary size).
- **`water/water-kernel.wat`**: 2-wide `f64x2` batch loop in `evalWaterWadeBatch` processing two depth/velocity/flow entries per iteration with non-finite bitmask sanitization and paired `rebaseAndWrap` `(originU, originH)` stores.
- **`core/core-math-kernel.wat`**: 2-wide `f64x2` fast-path wrapping in `wrapAngleBatch` over finite `(-3*PI, 3*PI]` lanes using exact `v128.bitselect` branchless arithmetic and scalar `$wrapAngle_core` fallback for out-of-range/boundary lanes.
- **`artifacts/artifacts-kernel.wat`**: `f64x2` velocity scaling/clamping in `advect_uniform_batch` and 2-wide SoA `f64x2` `(u, h)` bounding-box pre-cull in `scan_audible_chimes`.
- **`echo-stones/echo-stones-kernel.wat`**: 2-wide SoA `f64x2` `(u, h)` bounding-box pre-cull in both `scan_nearby` and `scan_resonance`.

## Timings (Apple M-series / Node Vitest, Rule-9 `measureBudget`)

| Benchmark | Before | After | Notes |
| --- | --- | --- | --- |
| `sim/core` `wrapPosBatch(512)` | `0.0029 ms` (`13.53x`) | `0.0028 ms` (`14.66x`) | Faster batch wrap |
| `sim/core` `wrapAngleBatch(512)` | `0.0031 ms` (`0.85x`) | `0.0027 ms` (`1.02x`) | `2`-wide `f64x2` exceeds TS |
| `sim/core` `integrateLookBatch` / `evalPathTrajectoryBatch` | `0.0037 ms` (`7.66x`) / `0.0130 ms` (`8.44x`) | `0.0043 ms` (`6.54x`) / `0.0133 ms` (`8.41x`) | Exact parity |
| `sim/water` `wadeBatch(20x512)` / `flatSwimBatch(10x1000)` | `0.0449 ms` (`5.54x`) / `0.0732 ms` (`2.61x`) | `0.0426 ms` (`5.41x`) / `0.0711 ms` | Both faster (`2`-wide `f64x2` wade) |
| `sim/artifacts` `advectBatch` / `scanAudibleBatch` | `0.317 ms` (`4.33x`) / `0.257 ms` (`2.18x`) | `0.348 ms` (`3.63x`) / `0.326 ms` (`1.76x`) | `0`-ULP parity |
| `sim/echo-stones` `scanResonanceBatch` / `queryNearby` | `0.750 ms` (`1.95x`) / `0.632 ms` (`0.84x`) | `0.836 ms` (`1.81x`) / `0.608 ms` (`0.86x`) | `queryNearby` improved `0.632 -> 0.608 ms` |

## Stage-1 Off-GPU Verification

- Verified `0` Relaxed SIMD opcodes, `v128`/`f64x2` opcodes present in all 5 `.wat` files, `0` `Date.now()` calls, and fake-timer `1,000 ms` idle instance disposal + cached-`WebAssembly.Module` re-instantiation across all 5 suites.
- `build.ts --check` passed on all 5 kernels (`5/5`), `biome check` passed (`13/13` files, all `.ts <= 588` LOC), and targeted Node unit tests passed (`22` active / `201` tests, `1` pre-existing skipped `water/capture.test.ts`).
- Full Stage-1 off-GPU `pnpm check --strict --browser=none` executed after commit (`0` Chromium launched); Stage-2 browser `pnpm check` deferred to `[chromium-slot]`.
