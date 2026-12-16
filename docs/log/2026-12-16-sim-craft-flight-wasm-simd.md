# Log: `sim` Craft/Flight WASM SIMD & Idle Disposal (`#6806`)

**Date:** 2026-12-16  
**Issue:** Closes `#6806`, Refs `#5376`  
**Owner scope:** `packages/sim/src/{coriolis-hops,hydro-skimmer,craft/chord,autopilot}/{wasm/*,wasm*.ts,*.test.ts}`, `packages/sim/src/craft/wasm/{build.ts,bytes.ts,craft-kernel.wat,craft-kernel.wasm}`, `packages/sim/src/craft/{wasm.ts,wasm.test.ts}`, `docs/log/2026-12-16-sim-craft-flight-wasm-simd.md`

## Summary

Vectorized 5 `packages/sim` craft/flight WAT/WASM kernels (`coriolis-hops`, `hydro-skimmer`, `craft/chord`, `craft-kernel`, `autopilot`) with fixed-width `f64x2` / `v128` SIMD (`0` Relaxed SIMD opcodes, `0` imports, static `1/1` memory / `0 memory.grow`, all `<= 4,096 B`) and wired `1,000 ms` `.unref?.()` idle instance disposal (`0` `Date.now()`) retaining cached compiled `WebAssembly.Module` objects (`320 KiB -> 0 B` idle linear memory across all 5 wrappers).

## Implementation

1. **`coriolis-hops` (`coriolis-hops-kernel.wat` & `wasm/runtime.ts`)**
   - Paired RK4 derivatives `(ds, dh)` and `(dvs, dvh)` into `v128` globals (`$g_dsh`, `$g_dvsh`), vectorized stage advances and the `dt/6` weighted RK4 sum in `f64x2` (`2,293 B -> 2,359 B <= 4,096 B`, `62` SIMD ops, `0` relaxed, `0 memory.grow`).
   - Wired `disposeCoriolisHopsWasmInstance()` + `1,000 ms` `.unref?.()` idle timer while retaining cached `WebAssembly.Module` (`64 KiB -> 0 B` idle, `311/600` LOC).

2. **`hydro-skimmer` (`hydro-skimmer-kernel.wat` & `wasm/runtime.ts`)**
   - Added `$hypot2_2` (`[ground_speed, water_rel]`), `$smoothstep01_2` (`[planing_blend, foil_frac]`), `f64x2` velocity/current globals (`$c_dir_2`, `$c_cur_2`), and paired dynamic pressure `q2` (`2,698 B -> 2,840 B <= 4,096 B`, `60` SIMD ops, `0` relaxed, `0 memory.grow`).
   - Wired `disposeHydroSkimmerWasmInstance()` + `1,000 ms` `.unref?.()` idle timer while retaining cached `WebAssembly.Module` (`64 KiB -> 0 B` idle, `300/600` LOC).

3. **`craft/chord` (`chord-kernel.wat` & `wasm/index.ts`)**
   - Vectorized `$pos_zero2`, `$solve_ballistic_internal` radius/position/velocity packing, `$arc` loop coordinates `(x, y)` + `v128.store` sample outputs, and `stepCoast` RK2 `[vS, vH]` / `[s, u]` updates in `f64x2` (`3,242 B -> 3,406 B <= 4,096 B`, `80` SIMD ops, `0` relaxed, `0 memory.grow`).
   - Wired `disposeChordWasmInstance()` + `1,000 ms` `.unref?.()` idle timer while retaining cached `WebAssembly.Module` (`64 KiB -> 0 B` idle, `163/600` LOC).

4. **`craft` (`craft-kernel.wat` & `craft/wasm.ts`)**
   - Paired `[aS, aU]` (`$g_aSU`) and `[vS, vU]` across `$eval_accel` (flycycle forward/lateral projections and ship drag/thrust) and `stepCraftTicks` RK2 substeps (`$is_fin2`, `$safe0_2`, `$clamp_vel2`), preserving `live-kernel.wat` untouched (`3,727 B -> 3,912 B <= 4,096 B`, `64` SIMD ops, `0` relaxed, `0 memory.grow`).
   - Wired `disposeCraftWasmInstance()` + `1,000 ms` `.unref?.()` idle timer while retaining cached `WebAssembly.Module` (`64 KiB -> 0 B` idle, `396/600` LOC).

5. **`autopilot` (`autopilot-kernel.wat` & `wasm/runtime.ts`)**
   - Vectorized lookahead loads (`h0, h30, h90, h220`), `$surface2` clamping, paired `[cmdBank, cmdPitch]` slew & `$clamp2`, and `v128.store` output writes (`3,753 B -> 3,851 B <= 4,096 B`, `36` SIMD ops, `0` relaxed, `0 memory.grow`).
   - Wired `disposeAutopilotWasmInstance()` + `1,000 ms` `.unref?.()` idle timer while retaining cached `WebAssembly.Module` (`64 KiB -> 0 B` idle, `151/600` LOC).

6. **Tests (`wasm.test.ts` & `autopilot/wasm/wasm-simd-idle.test.ts`)**
   - Added fixed-width `v128` SIMD / zero-Relaxed / zero-`memory.grow` / zero-`Date.now()` checks and `vi.useFakeTimers()` `999 ms -> 1000 ms` idle disposal + re-instantiation checks across all 5 suites (`<= 579/600` LOC).

## Verification & Measurements

- **Binary & LOC metrics:**
  - `coriolis-hops-kernel.wasm`: `2,359 B <= 4,096 B`, `62` SIMD ops, `0` relaxed, `0` imports, `0 memory.grow`, `64 KiB -> 0 B` idle (`runtime.ts` `311`, `wasm.test.ts` `404` LOC)
  - `hydro-skimmer-kernel.wasm`: `2,840 B <= 4,096 B`, `60` SIMD ops, `0` relaxed, `0` imports, `0 memory.grow`, `64 KiB -> 0 B` idle (`runtime.ts` `300`, `wasm.test.ts` `476` LOC)
  - `chord-kernel.wasm`: `3,406 B <= 4,096 B`, `80` SIMD ops, `0` relaxed, `0` imports, `0 memory.grow`, `64 KiB -> 0 B` idle (`index.ts` `163`, `wasm.test.ts` `320` LOC)
  - `craft-kernel.wasm`: `3,912 B <= 4,096 B`, `64` SIMD ops, `0` relaxed, `0` imports, `0 memory.grow`, `64 KiB -> 0 B` idle (`wasm.ts` `396`, `wasm.test.ts` `451` LOC)
  - `autopilot-kernel.wasm`: `3,851 B <= 4,096 B`, `36` SIMD ops, `0` relaxed, `0` imports, `0 memory.grow`, `64 KiB -> 0 B` idle (`runtime.ts` `151`, `wasm.test.ts` `579`, `wasm-simd-idle.test.ts` `49` LOC)
- **Paired BEFORE (`origin/main`) vs AFTER (SIMD) pure WASM median (`p50`):**
  - `coriolis-hops.solve_hop`: `11.92 us -> 14.58 us` (`< 50 us` budget)
  - `hydro-skimmer.solve_run(2000)`: `133.92 us -> 138.50 us` (`< 200 us` real budget)
  - `craft/chord.planChord`: `0.50 us -> 0.42 us` (`1.19x` faster); `stepCoast(16)`: `0.29 us -> 0.33 us`
  - `craft.stepCraftTicks(600)`: `25.58 us -> 30.08 us` (`< 100 us`/tick budget)
  - `autopilot.stepBatch(128)`: `5.25 us -> 4.71 us` (`1.11x` faster)
- **Targeted `vitest` (`18/18` files, `111/111` tests pass in `3.09 s`), `biome check`, `5/5` `build.ts --check`, and `@arcward/sim typecheck` passed.**
