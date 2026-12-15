# Weather Band Fixed-Width SIMD & Pure-TS Optimization (#6694, Refs #5376)

[antigravity wave41-builder] Optimization of `packages/worldgen/src/weather/` (`sampleWeatherBandTs` and `weather-band-kernel.wat` fixed-width WASM SIMD) following Design 70 (`ALGO_TS_FIRST`, fixed-width SIMD only, `<= 4,096 B`, bounded memory, `0-ULP` bit-exact parity).

## Scope & Ownership

- **Owned files modified/added:**
  - `packages/worldgen/src/weather/band-ts.ts` (new, `445` LOC `<= 600`)
  - `packages/worldgen/src/weather/field.ts` (`818` LOC, shrunk `-54` LOC below legacy `872` cap)
  - `packages/worldgen/src/weather/wasm/weather-band-kernel.wat` (`772` LOC)
  - `packages/worldgen/src/weather/wasm/weather-band-kernel.wasm` (`3,814 B <= 4,096 B`, `-282 B` headroom)
  - `packages/worldgen/src/weather/wasm/bytes.ts` (rebuilt via `node packages/worldgen/src/weather/wasm/build.ts`)
  - `packages/worldgen/src/weather/wasm/runtime.ts` (`358` LOC `<= 600`)
  - `packages/worldgen/src/weather/wasm/wasm.test.ts` (`307` LOC `<= 600`)
  - `packages/worldgen/src/weather/weather.test.ts` (`425` LOC `<= 600`)
  - `docs/log/2026-12-15-perf-weather-band-simd.md`
- **`CORE_TOUCHED=0`**, no `packages/core` or `pnpm-lock.yaml` changes.
- **`point-kernel.wat` (`weatherAt` / `weatherInto`) audit:** Already near cap at `3,914 B / 4,096 B` (`182 B` headroom), `1/1` page (`64 KiB`), `271 ns/sample` (`4.42x` faster than `1,198 ns` pure-TS). Left untouched.

## Root Cause Found in Profiling

In `origin/main@f622b2634`, `sampleWeatherBand` called scalar JS `fbm2Tile(...)` for **both** the TS and WASM paths before invoking the WASM kernel. On `256x32`, `fbm2Tile` alone took `~225 us` (`~80%` of the `237.25 us` baseline WASM call), while the old scalar WASM kernel only evaluated the post-noise rain/cloud/precip pass.

## Implementation Summary

### 1. Pure-TS `ALGO_TS_FIRST` (`band-ts.ts` + `field.ts`)
- Shared `@arcward/noise`-identical `WEATHER_GX` / `WEATHER_GY` 256-entry gradient LUTs (`0-ULP` parity with `packages/noise/src/lattice.ts`).
- Hoists ring-invariant bilinear rain wetness (`baseWet[y * width + x]`) in a per-context cache keyed on `(rainGrid, ns, nu, width, height, baseRainMm, demandBase)` — **never memoizing `timeS`** or synoptic output.
- Precomputes per-ring lattice X hashes (`hx0[px0]`, `hx1[px1]`) and per-column synoptic LUTs (`colFx0/colTx0/colU0`, `colFx1/colTx1/colU1`), uses double-buffered row gradient caches with wrap ghost slot `[period]`, and inlines cloud/precip math without per-pixel `fbm2Tile` or `@arcward/detmath` wrapper overhead.

### 2. Fused Fixed-Width WASM SIMD Kernel (`weather-band-kernel.wat` + `runtime.ts`)
- Fuses the 2-octave periodic synoptic `fbm2`, ring-invariant `baseWet` cache (`buildBaseWet`), and cloud/precip quantization (`evalWeatherBand`) into one synchronous `<= 4,096 B` module (`3,814 B` raw `.wasm`, `0` imports, `0` Relaxed SIMD opcodes).
- Uses 16-byte-aligned interleaved `GXY[256]` gradient pairs, `i32x4` SIMD corner hashing (`4` corners/iter in `$prepOctRow`), `f64x2` SIMD row gradient scaling and column LUT setup, and a branchless `f64x2` + `i8x16.shuffle` inner pixel loop (`2` pixels/iter) with hoisted `v128` constants and safe `i32.store16` tail writes (`+8 B` pad).
- Exact 4-op `round255` quantization: for all finite binary64 `v` in `[0, 1]` (`x = v * 255` in `[0, 255]`), `x >= 0.5 ? trunc(x + 0.5) : 0` matches JS `Math.round(v * 255)` with `0` differences across all IEEE-754 boundary values (including `0.5 - 2^-53`), eliminating `f64x2.floor`.
- **Bounded linear memory:** Right-sized from `(memory 8 256)` (`512 KiB` initial / `16 MiB` max) to `(memory (export "mem") 3 128)` (`192 KiB` initial / `8 MiB` max -> **`-62.5%` initial resident RAM**, **`-50%` max cap**). Standard `256x32` fits in `3` pages with `0` `mem.grow`; `1024x32` grows to `7` pages (`448 KiB < 512 KiB`).
- **Deterministic zero-overhead idle disposal:** Uses a second-chance boolean flag (`usedSinceIdleTick`) with `createWasmIdleController` — zero `Date.now()` calls, zero hot-path `clearTimeout`/`setTimeout` churn, keeps the instance warm under steady frame cadence, and releases automatically after idle or synchronously on `disposeWeatherBandWasmInstance()`.

## Measurements

### `bench:logic -- --filter features` (`256x32` weather band)

| Variant | Baseline (`f622b2634`) p50 | Candidate p50 | Candidate p95 | Candidate IQR | Speedup vs Baseline |
| --- | ---: | ---: | ---: | --- | ---: |
| `weatherBand(256x32) pure-ts` | `1,800.00 us` (`1.80 ms`) | **`87.88 us`** | `157.08 us` | `[86.1, 90.5]` | **`20.48x` faster** |
| `weatherBand(256x32) wasm` | `237.25 us` | **`43.92 us`** | `55.46 us` | `[43.2, 44.7]` | **`5.40x` faster** (`40.98x` vs baseline TS) |

- **A/B Verdict (`features.bench.ts`):** `pure-ts -> wasm`: `87.88 us -> 43.92 us`, **`2.00x`**, `Overlap: no`, **`WASM_WINS`**.

### `1024x32` Budget (`wasm.test.ts` & `weather.test.ts` via `@arcward/perfkit` `measureBudget`)

| Benchmark | Baseline (`f622b2634`) | Candidate | Speedup |
| --- | ---: | ---: | ---: |
| `sampleWeatherBand(1024x32) pure-ts` | `2.4222 ms` | **`0.2629 ms`** | **`9.21x` faster** |
| `sampleWeatherBand(1024x32) wasm` | `0.9760 ms` | **`0.1318 ms`** (`0.1312 ms` norm) | **`7.41x` faster** (`18.38x` vs baseline TS; `4.5x` below `0.60 ms` real target) |

### Cold Start, Memory, Binary Size & Moving-Time Integrity

- **Raw `.wasm` size:** `3,814 B <= 4,096 B` (`node packages/worldgen/src/weather/wasm/build.ts --check` passed).
- **Relaxed SIMD opcodes:** `0` (verified in `.wat` and `wasm.test.ts`).
- **Imports:** `0`.
- **Linear memory:** `3` initial pages (`192 KiB`), `128` max pages (`8 MiB`), `mem.grow(126)` throws `RangeError`.
- **Cold compile + instantiate:** `p50 = 0.0137 ms` (`13.7 us`), `p95 = 0.0235 ms` -> **`N_amortize = 1`** (paid back on the first band call vs both baseline and optimized TS).
- **Moving-time vs same-time (`256x32` standalone microbench):** moving `timeS` `p50 = 33.24 us` (`p95 = 34.10 us`) vs constant `timeS` `p50 = 32.86 us` (`p95 = 34.06 us`) — confirms zero `timeS` memoization.
- **`0-ULP` Bit-for-Bit Parity:** Verified exact byte-for-byte parity between WASM SIMD, optimized pure-TS, and an unoptimized `@arcward/noise` `fbm2Tile` scalar oracle across all 5 ring presets (`bishop`, `small`, `tuned`, `orbital`, `great`), odd/degenerate dimensions (`1x1`, `1x17`, `3x5`, `17x13`, `257x33`, `0x32`, `1024x1`, `1024x32`), negative/moving `timeS`, idle disposal + re-instantiation, and `golden/1-dev/weather.json`.

## Verification

- **Stage 1 (off-GPU Node checks, `0` Chromium, commit `3deb2d9b6`):**
  - `env -u CI pnpm check --strict --browser=none`: passed in `104 s` (`24/24` repo checks in `4.3 s`, affected typecheck/lint/Node tests/build in `99.6 s`, `bundle-budget: passed`).
  - `pnpm --filter @arcward/tool-check test`: `31/31` files / `233/233` tests passed (`wasm-simd-fallback`, `wasm-bounds`, `wasm-and-dom`, `ratchets`, `no-model-names`, `pr-quality-guards`).
  - `node packages/worldgen/src/weather/wasm/build.ts --check`: passed (`3,814 B <= 4,096 B`).
- **Stage 2 (browser/WebGPU + `Workers Builds: arcward`, merged `origin/main@690e6f632`):**
  - `@arcward/worldgen:test:browser` on identical non-doc commit `a664f50e2`: `23/23` files / `34/34` tests passed in `3.46 s` (including `src/weather/golden.browser.test.ts` in `9 ms`), `bundle-budget: passed`, `CHROMIUM_PROCS=0`.
  - `Workers Builds: arcward` on `a664f50e2`: `completed / success` (`id=152955653078`).
  - Filed unassigned `found` issue `#6705` for an unrelated `1000 ms` default `vi.waitFor` boundary flake observed in `apps/web/src/lore-decoder/journey-clue.test.ts:672`.
  - Final exact-head `env -u CI pnpm check --strict` verified on the head commit after this docs-only log update (`NONDOCS_DIFF_PARITY=IDENTICAL` to `a664f50e2`; recorded in PR comment).
