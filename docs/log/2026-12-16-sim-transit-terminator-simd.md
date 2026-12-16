# Log: `sim/transit` + `sim/weather-terminator` WASM SIMD & Idle Disposal (`#6800`)

**Date:** 2026-12-16  
**Issue:** Closes `#6800`, Refs `#5376`  
**Owner scope:** `packages/sim/src/transit/wasm/*`, `packages/sim/src/weather-terminator/wasm/*`, `docs/log/2026-12-16-sim-transit-terminator-simd.md`

## Summary

Vectorized both `packages/sim` transit & weather-terminator WAT/WASM kernels using fixed-width `f64x2` / `v128` SIMD (`0` Relaxed SIMD opcodes, `0` imports, `0 memory.grow`) and wired `1,000 ms` `.unref?.()` idle instance disposal (`0` `Date.now()`) while keeping the compiled `WebAssembly.Module` cached (`320 KiB -> 0 B` idle WASM linear memory).

## Implementation

1. **`packages/sim/src/transit/wasm/transit-kernel.wat` & `index.ts`**
   - Vectorized `deltaPosS` (`$deltaPosS2`), 3D distance norm (`$hypot3_2`), branchless degree-17 Horner `atan2` (`$atan2_2`), angle wrapping (`$wrapAngle2`), `$clampUnit2`, `$floorMod2`, `$smootherstep2`, and `$smootherstepDeriv2` in `f64x2` (`381` SIMD instructions decoded by `wasm-objdump -d`, `0` Relaxed SIMD, `0 memory.grow`).
   - `scanStations` pairs surface and vault coordinates into `[surf, vault]` `f64x2` lanes for simultaneous seam-wrapped distance checks.
   - `evalRideSamples` runs paired 2-sample `$evalRideAt2` steps (`v128.load` + `v128.store` across the 8 SoA output buffers, with scalar lane-0 tail for odd counts and scalar output mode when `count <= 0`), guarded by `v128.any_true` fast-paths for constant-slope cruise intervals.
   - Wired `1,000 ms` `.unref?.()` idle timeout (`IDLE_DISPOSE_MS = 1000`, zero `Date.now()`) + `disposeTransitWasmInstance()`, `getTransitWasmMemoryBytesForTest()`, `hasTransitWasmCompiledModuleForTest()`, and `resetTransitWasmForTests()` releasing `3` static pages (`192 KiB -> 0 B` idle) while retaining the compiled `WebAssembly.Module`.

2. **`packages/sim/src/weather-terminator/wasm/terminator-kernel.wat` & `index.ts`**
   - Vectorized `$is_fin2`, `$clamp01_2`, `$hermite2`, `$smoothstep2`, `$floor_mod2`, and `$smooth_wave2` in `f64x2` (`74` SIMD instructions decoded by `wasm-objdump -d`, `0` Relaxed SIMD, `0 memory.grow`).
   - Paired turbulence waves (`gustPulse`), plate boundaries (`$squares_sun`), and mist/dew opacity clamping (`v128.load` on contiguous `[152..168)` / `[192..208)` header fields + `$clamp01_2`), and eliminated the 10 `$g_o0..$g_o9` globals in favor of direct `[256..336)` output buffer writes with `memory.fill` clearing so binary size stays strictly `<= 4,096 B` (`4,092 B`).
   - Wired `1,000 ms` `.unref?.()` idle timeout + `disposeTerminatorWasmInstance()` (also clearing `defaultTuningLoaded` so a fresh instance reloads default tuning cleanly), `getTerminatorWasmMemoryBytesForTest()`, `hasTerminatorWasmCompiledModuleForTest()`, and extended `resetTerminatorWasmForTests()`, releasing `2` static pages (`128 KiB -> 0 B` idle) while retaining the compiled `WebAssembly.Module`.

3. **Tests (`wasm.test.ts` in both packages)**
   - Added fixed-width `v128` SIMD / zero Relaxed / zero `memory.grow` / zero `Date.now()` checks and `vi.useFakeTimers()` `999 ms -> 1000 ms` idle disposal & re-instantiation parity tests (`<= 600` LOC on all modified `.ts` files).

## Verification & Measurements

- **Binary metrics:**
  - `transit-kernel.wasm`: `3,105 B -> 3,914 B` (`<= 4,096 B`), `381` SIMD ops (`0` relaxed), `0` imports, `0 memory.grow`, `3/3` static pages (`192 KiB -> 0 B` idle)
  - `terminator-kernel.wasm`: `4,044 B -> 4,092 B` (`<= 4,096 B`), `74` SIMD ops (`0` relaxed), `0` imports, `0 memory.grow`, `2/2` static pages (`128 KiB -> 0 B` idle)
  - Modified `.ts` line counts (`wc -l`): `transit/wasm/index.ts` `521`, `transit/wasm/wasm.test.ts` `565`, `weather-terminator/wasm/index.ts` `469`, `weather-terminator/wasm/wasm.test.ts` `502` (all `<= 600`)
- **Paired BEFORE (`origin/main@fa74b2a53`) vs AFTER (SIMD) pure WASM median (`p50`, 1500 runs, 300 warmups):**
  - `transit.evalRideSamples(512)`: `15.08 us -> 10.08 us` (`1.50x` faster, `-33.2%`)
  - `transit.scanStations(512)`: `4.92 us -> 4.67 us` (`-5.1%`)
  - `terminator.evalBatch(512)`: `65.33 us -> 61.50 us` (`-5.9%`)
  - `terminator.evalSample x 100`: `15.37 us -> 15.79 us` (parity, `< 400 us` budget)
- **End-to-end `vitest` (`src/transit/` + `src/weather-terminator/`, `measureBudget`):**
  - `transit/wasm/wasm.test.ts`: `sampleTrajectory(512)` `0.0440 ms` vs `0.2674 ms` TS (`5.73x`); `discoverNearbyStations(512)` `0.0397 ms` vs `0.0775 ms` TS (`1.95x`)
  - `weather-terminator/wasm/wasm.test.ts`: `single(100)` `0.0497 ms` vs `0.2027 ms` TS (`4.08x`); `batch(512)` `0.0540 ms` vs `0.8470 ms` TS (`15.70x`)
  - All `7/7` test files (`48/48` tests), `biome check`, `build.ts --check`, and `@arcward/sim typecheck` passed.
