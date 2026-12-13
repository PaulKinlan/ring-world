# 2026-12-13 — `perf-w45-worldgen-caves-ecology-simd` (#5886)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/perf-5886-worldgen-caves-ecology-simd`
- **PR:** `#5888` (`Closes #5886`, Wave 45-D)
- **Owns:** `packages/worldgen/src/caves/**` (excl. `terrain/**`), `packages/worldgen/src/ecology/**`, `docs/log/2026-12-13-perf-w45-worldgen-caves-ecology-simd.md`

## Summary of `v128` Fixed-Width SIMD Kernel Upgrades

Upgraded the three compute-dense worldgen kernels under `caves/` and `ecology/` to bounded `v128` Fixed-Width SIMD (`0xfd` opcodes only, zero Relaxed SIMD, zero external WASM imports, explicit bounded `(memory min max)`, `<= 4,096 B` each) while preserving **0-ULP / bit-exact** parity with all pure-TS fallbacks:

1. **`packages/worldgen/src/ecology/wasm/ecology-step-kernel.wat`** (`3,156 B <= 4,096 B`, `(memory 8 512)`, `0` imports)
   - Vectorized `$fillColDynSuit` using `i32x4` clamped thermal shifts + exact `i64x2.extmul_{low,high}_i32x4_u` + `i64x2.ge_s` overflow guards matching scalar `Math.imul`/Q16 semantics bit-for-bit.
   - Vectorized migration outflow (`$migFlowPair4` using `i64x2.extmul_*` across `(u16_hi * rateLo)`) and masked 4-species `$storeU16x4` stores (supporting odd/unaligned `spCount` via precomputed tail mask + `[960..1023]` scratch).
   - Vectorized `$migVecLoop`, `$migOnlyVec`, `$zeroGL`, and `$bioVecLoop`; added `+ 64` safety headroom to `totalBytes` in `packages/worldgen/src/ecology/wasm/runtime.ts`.
2. **`packages/worldgen/src/ecology/init-wasm/ecology-init-kernel.wat`** (`3,843 B <= 4,096 B`, `(memory 6 8)`, `0` imports)
   - Interleaved `GXY[256 * 2]` gradient table in `[0..4095]` (`runtime.ts`), enabling vectorized 4-corner `i32x4` xxHash32 + `f64x2` gradient-dot bilinear sampling in `$sampleSepOct`.
   - Vectorized `finishInitChunk` across 2 species at a time (`$spVecLoop`, `f64x2`, exact `$roundJs2` rounding and per-cell `habFitById[4]` for `land`, `sea`, `air`, `wall`) with scalar tail for odd `spCount`.
3. **`packages/worldgen/src/caves/wasm/caves-kernel.wat`** (`3,842 B <= 4,096 B`, `(memory 2 256)`, `0` imports)
   - Added `$evalNoisePlaneY` (4-corner `i32x4` xxHash32 avalanche + `f64x2` X-interpolation) populating `16`-byte-aligned Z-plane caches (`[y0v, y1v]`).
   - Added `$evalNoise3Pair` and hoisted column invariants in `evalCaveColumnDensities` to evaluate 2 adjacent heights `[h, h+1]` per loop step in `f64x2` SIMD (`$smoothstepx2`, `$fade5x2`, fast solid/surface-skin clamping, interior cavern/tunnel/mod masking, `v128.store`) with scalar boundary/undercroft/entrance/tail fallback.

## Paired `ABBA` Benchmarks & Verification (Off-GPU / `--browser=none`)

- **Wire sizes & `--check` (`node --experimental-strip-types .../build.ts --check`):**
  - `ecology-step-kernel.wasm`: `3,156 B` (`<= 4,096 B`, `0` imports, `WebAssembly.validate === true`)
  - `ecology-init-kernel.wasm`: `3,843 B` (`<= 4,096 B`, `0` imports, `WebAssembly.validate === true`)
  - `caves-kernel.wasm`: `3,842 B` (`<= 4,096 B`, `0` imports, `WebAssembly.validate === true`)
- **Paired interleaved `ABBA` benchmarks (`origin/main` scalar WASM vs `v128` SIMD, and vs pure-TS):**
  - `ecology-step-kernel` WASM ABBA (`1024x8x32` band, 16 reps): `1.3831 ms` (`1.3643..1.4130`) -> **`0.3547 ms` (`0.3522..0.3619`)** = **`3.90x`** speedup vs scalar WASM (non-overlapping IQRs); E2E `great 6538x8x32` vs TS: `121.87 ms` -> **`16.89 ms`** (**`7.22x`**, non-overlapping IQRs).
  - `ecology-init-kernel` WASM ABBA (`tuned 1414x45x32`, 12 reps): `17.8048 ms` (`17.5078..17.8723`) -> **`7.1982 ms` (`7.0304..7.2547`)** = **`2.47x`** speedup vs scalar WASM (non-overlapping IQRs); E2E `createEcologyGrid` `tuned` (`warmupSteps: 0`, 10 reps) vs TS: `186.38 ms` -> **`18.90 ms`** (**`9.86x`**, non-overlapping IQRs).
  - `caves-kernel` WASM ABBA (`324x18` interior deep-cave chunk, 24 reps): `0.0754 ms` (`0.0746..0.0768`) -> **`0.0522 ms` (`0.0519..0.0532`)** = **`1.44x`** speedup vs scalar WASM (up to `1.72x` standalone, non-overlapping IQRs); E2E `18^3` `evalCaveColumnDensitiesInto` vs TS (20 reps): `0.9202 ms` (`0.9095..0.9472`) -> **`0.2908 ms` (`0.2863..0.3026`)** = **`3.16x`** vs TS (non-overlapping IQRs; `caves/wasm.test.ts` budget `< 0.5 ms` satisfied at `0.267 ms`, `3.15x` vs `tsPoint`).
- **Bit-exact (`0-ULP`) & Test Suites (`--project node`, zero Chromium):**
  - `packages/worldgen` `src/ecology/`: `7/7` test files, `48/48` tests pass.
  - `packages/worldgen` `src/caves/`: `4/4` test files, `17/17` tests pass (including `golden/1-dev/caves.json` and `0-ULP` parity across all 5 ring presets + entrances).
