# Log: Fixed-Width `v128` SIMD in `light-kernel.wat` & `squaresParams` Caching (#6099)

- **Issue:** #6099 (`found`, `perf`, `size-M`)
- **Branch:** `antigravity/perf-6099-light-kernel-simd`

## Summary of Changes

1. **Fixed-Width `v128` (`f64x2`) SIMD in `packages/light/src/wasm/light-kernel.wat`:**
   - Vectorized `clamp01_v2`, `hermite_v2`, `smoothstep_v2`, `safe_fract_v2`, `sky_from_v2`, `k_sin_v2`, `k_cos_v2`, `sincos_v2`, `sq_vis_v2`, `store_out_v2`, `store_sun_out_v2`, and the two-lane (`i += 2`) hot batch loops in `evalSquaresBatch`, `evalOrbitalBatch`, and `evalArtificialBatch`.
   - Zero Relaxed SIMD opcodes (Fixed-Width SIMD `0xfd` prefix only); zero external imports; bounded 2-page fixed linear memory (`(memory (export "mem") 2 2)`).
   - Preserved 0-ULP (`Object.is`) bit-exact IEEE-754 parity across every scheme, odd/even tail lanes, negative zero, non-finite inputs, and fault overlays (verified in `src/wasm/wasm.test.ts`), matching left-to-right JS floating-point multiplication association order.
   - Moved `evalArtificialState` out of WASM into cached JS (`packages/light/src/artificial/state.ts` + `packages/light/src/wasm/runtime.ts`), passing `(n, dead, dim, gf, dg, isTrackSun, dayPhase, radiusM)` directly to `evalArtificialBatch`. Rebuilt `light-kernel.wasm` + `bytes.ts` at **4,089 bytes** (`<= 4,096 B` synchronous compile budget).
2. **Mutation-Safe `WeakMap<RingSpec, ...>` Invariant Caching:**
   - Added zero-allocation `squaresParamsFast`, `getOrbitalInvariant`, `prepareArtificialBatchParams`, and `resolveArtificialParamsCached` (`WeakMap<RingSpec, ...>` validated against object refs and raw numeric fields via `Object.is`) in `packages/light/src/wasm/params.ts`, wired across `packages/light/src/wasm/runtime.ts`, `packages/light/src/wasm/batch.ts`, and `packages/light/src/faults/eval.ts`.
   - Added `WeakMap<RingSpec, ...>` invariant caches for orbital scalar evaluation (`runtime.ts`), `specSeedHash32` (`packages/light/src/artificial/state.ts`), `squaresPackUniforms` (`packages/light/src/squares.ts`), `orbitalPackUniforms` (`packages/light/src/orbital.ts`), and `spectacleDayFraction` / `ringSpectacles` / `nextSpectacle` (`packages/light/src/spectacle.ts`).
3. **Regression Tests:**
   - `packages/light/src/wasm/wasm.test.ts`: Added tests asserting Fixed-Width `v128` SIMD (`0xfd`) presence with zero Relaxed SIMD instructions, odd/even SIMD tail parity (`n = 1, 2, 3, 5, 17`), and in-place `RingSpec` mutation invalidation across `WeakMap` caches.
   - `packages/light/src/spectacle.test.ts`: Added regression coverage confirming in-place `RingSpec` mutation invalidates spectacle invariant caches cleanly.

## Measurements (`pnpm --filter @arcward/light bench`)

### Before (`origin/main`, raw WASM `4,053 B`)

- **Cold WASM lifecycle:** `raw=4053B`, `b64=5404B`, `decodeBase64=0.0048ms`, `WebAssembly.Module=0.0053ms`, `WebAssembly.Instance=0.0234ms`, `coldTotal=0.0335ms`
- **Scalar 50k projected (`5k` sampled):**
  - `squares` (WASM): `70.671 ms` (`mean 7.0671 ms`, `min 6.5349 ms`, `speedup=1.67x` vs TS `117.717 ms`)
  - `orbital` (WASM): `46.052 ms` (`mean 4.6052 ms`, `min 3.7670 ms`, `speedup=1.35x` vs TS `62.233 ms`)
  - `artificial` (WASM): `47.855 ms` (`mean 4.7855 ms`, `min 4.2591 ms`, `speedup=2.27x` vs TS `108.438 ms`)
  - `squares+8faults` (WASM): `62.452 ms` (`mean 6.2452 ms`, `min 6.1537 ms`, `speedup=1.65x` vs TS `103.224 ms`)
- **Batch 1024 (including JS SoA input packing + output subarray copies):**
  - `squares`: `wasm=0.2142 ms` (`min 0.2017 ms`, vs `ts=1.9909 ms`, `9.30x`)
  - `orbital`: `wasm=0.0821 ms` (`min 0.0794 ms`, vs `ts=1.0000 ms`, `12.18x`)
  - `artificial`: `wasm=0.2094 ms` (`min 0.2040 ms`, vs `ts=1.8905 ms`, `9.03x`)
  - `faults`: `wasm=0.1040 ms` (`min 0.0894 ms`, vs `ts=2.0919 ms`, `20.12x`)
- **Pure TS:** `spectacle=6540.1 ns/op` (`1.6743 ms` / 256x), `lightUniforms=1458.6 ns/pack` (`1.4937 ms` / 1024x)

### After (Fixed-Width `f64x2` `v128` SIMD + WeakMap caches, raw WASM `4,089 B`)

- **WASM binary:** `light-kernel.wasm = 4,089 B (<= 4,096 B)`, `b64=5,452 B`, `pages=2/2`, 0 imports, `build.ts --check` passes cleanly.
- **Cold WASM lifecycle:** `decodeBase64=0.0046ms..0.0095ms`, `WebAssembly.Module=0.0061ms..0.0104ms`, `WebAssembly.Instance=0.0321ms..0.1019ms` (host preemption tail on later run), `coldTotal=0.0480ms..0.1126ms`
- **Observed `bench` (quiet production-code run / post-test-edit run on shared host):**
  - `squares` scalar 50k proj (WASM): **`36.107 ms`** (`mean 3.6107 ms ±0.09%`, `min 3.1235 ms`, **1.96x** faster than `70.671 ms` baseline)
  - `orbital` scalar 50k proj (WASM): **`32.932 ms`** (`mean 3.2932 ms ±5.37%`, `min 2.7430 ms`, **1.40x** faster than `46.052 ms` baseline)
  - `artificial` scalar 50k proj (WASM): **`42.231 ms`** (`mean 4.2231 ms ±4.83%`, `min 3.6133 ms`, **1.13x** faster than `47.855 ms` baseline)
  - `squares+8faults` scalar 50k proj (WASM): **`47.887 ms`** (`p75 3.6214 ms`, `min 3.5502 ms`, **1.30x** faster than `62.452 ms` baseline)
  - `spectacle almanac (256x)`: **`2113.5 ns/op`** (`0.5411 ms`, `min 0.3872 ms`, **3.09x** faster than `6540.1 ns/op` baseline)
  - `lightUniforms pack (1024x)`: **`758.0`–`774.3 ns/pack`** (`0.7762 ms ±0.55%` / `0.7929 ms ±1.93%`, **1.88x–1.92x** faster than `1458.6 ns/pack` baseline)
- **Unit & microbudget verification (`pnpm --filter @arcward/light test`):**
  - `11/11` test files, `77/77` tests passed with strict `Object.is` 0-ULP parity; `batch1024 squares` kernel in `wasm.test.ts` measured `0.0433–0.0661 ms` (`track-sun batch: 0.0869–0.0909 ms`).

## Checks Run

- `node packages/light/src/wasm/build.ts --check` — passed (`4089 bytes <= 4096`)
- `pnpm --filter @arcward/light typecheck && pnpm --filter @arcward/light lint && pnpm --filter @arcward/light test` — passed (`11/11` files, `77/77` tests)
- `pnpm --filter @arcward/light bench` — passed (`3/3`)
- `env -u CI pnpm check --strict --browser=none` — passed on `01905a71c` in `59 s` (`repo checks` `3.1 s`, `17/17` affected Turbo tasks, `bundle-budget: passed`, `0` Chromium)
- Stage 2 Metal 3 (`ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`) — running after final `origin/main` merge (recorded on PR comment)
