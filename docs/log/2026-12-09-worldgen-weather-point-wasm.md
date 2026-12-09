# Session Log: `perf(worldgen/weather,wasm)` — `point-kernel.wat` for `weatherInto()` (#2024)

**Tool / Model:** `[antigravity gemini-flash-next]`
**Issue:** [#2024](https://github.com/PaulKinlan/ring-world/issues/2024) (from `#4452` item 4)
**Date:** 2026-12-09

## Goal

Profile `weatherInto()` in `packages/worldgen/src/weather/field.ts` (since existing `weather-band-kernel.wat` only accelerates coarse `sampleWeatherBand()`), determine whether runtime evaluation is already negligible (`< 0.5 us`), and if not (`>= 1.5x` real speedup achievable at `0`-ULP bit-exact parity), accelerate `weatherInto()` (`evaluateCore` + `nearestStormCore` 3x3 storm grid + synoptic/gust `fbm2`) via a `<= 4,096 B` WAT/WASM kernel without editing `weather-band-kernel.wat`, `packages/core`, or `pnpm-lock.yaml`.

## Baseline Profile (`origin/main@ac81b9c8`, Node v25.3.0 / Vitest 5.1.0, `presets.great`)

- `weather.test.ts` budget check: **`1,293 ns/sample`** (`sampleWeatherBand(1024x32)` already WASM-accelerated at `0.36 ms`).
- Isolated Vite-SSR Node microbenchmark (`N = 20,000`, `presets.great`):
  - `weatherInto` (full TS `evaluateCore` + `climateInto` WASM): **`1,369–1,401 ns/sample`** (`1,743 ns/sample` when climate WASM disabled for `workerd` parity) — **2.7x–2.8x above** the `0.5 us` negligible floor.
  - Sub-components: `climateInto` WASM `71.3 ns`, `synoptic` 2-oct `fbm2` `219.6 ns`, `gust` 1-oct `fbm2` `124.4 ns`, `nearestStormCore` `63.1 ns`, `preamble` `19.7 ns`, `evaluateCore` 17-param JS call + V8 deopts accounted for the remaining wrapper overhead.

## Changes

- **`packages/worldgen/src/weather/wasm/point-kernel.wat` -> `point-kernel.wasm` (**`3,913 B <= 4,096 B`**, zero host imports):**
  - Implements bit-exact (`0`-ULP `Object.is` match to JS) `$dexp` (`@arcward/detmath` FreeBSD `fdlibm` `e_exp.c` + `scalbn`), `$smoothstep`, `$clamp`, `$wrap`, `$hash2Unit`, `$gradOctave`, 2-octave synoptic `fbm2`, 1-octave gust `fbm2`, 3x3 lattice `nearestStormCore`, wind/cloud/precip (`rain`/`snow`/`dust`/`none`)/thin-air/visibility evaluation in a single synchronous `evalWeatherPoint` WASM call.
- **`packages/worldgen/src/weather/wasm/point-build.ts` & `point-bytes.ts`:**
  - `resolveWat2Wasm()`-gated compiler enforcing `WebAssembly.validate` + `<= 4,096 B` cap (`point-build.ts --check` verified).
- **`packages/worldgen/src/weather/wasm/point-runtime.ts`:**
  - Synchronous zero-import module instantiation with monotonic `stateId` per-ring cache (`ringF64`, `ringI32`, `octStart`), integer/finite geometry bounds guards (`<= MAX_SAFE_CELLS`, `> 0`), and `setWeatherPointWasmDisabled` test hook mirroring `workerd`.
- **`packages/worldgen/src/weather/field.ts`:**
  - Added per-`RingContext` `lastTimeS` cache for time-only advection/season terms and routed `weatherInto()` through `tryEvalWeatherPointWasm` with full `evaluateCore` TS fallback.
- **`packages/worldgen/src/weather/wasm/point-wasm.test.ts`:**
  - Verified `<= 4,096 B` zero-import binary + `point-build.ts --check`, `0`-ULP (`Object.is`) bit-exact parity across all 5 ring presets × 96 samples + extreme/degenerate edge inputs (`-0`, `1e308`, negative terrain height, high-alt thin air, alternating ring contexts), bounds/disabled fallback, and Rule-9 `10x` CI budget (`measureBudget`, `0` raw `performance.now()`).
- Zero edits to `weather-band-kernel.wat`, `packages/core`, or `pnpm-lock.yaml`.

## Measurements

### Vitest (`pnpm --filter @arcward/worldgen exec vitest run --project node src/weather/`)

- `weather.test.ts` (`weatherInto`, `presets.great`, `n = 50,000`): **`1,293 ns/sample` -> `290 ns/sample`** (`4.46x` faster; `0.38 ms` for `sampleWeatherBand(1024x32)`).
- `point-wasm.test.ts` (`presets.great`, `n = 20,000`): **WASM = `274 ns/sample`** (norm `274 ns`, factor `1.00`) vs **TS = `1,229 ns/sample`** (**`4.48x` faster**, well under `2,000 ns` budget / `20,000 ns` Rule-9 10x CI cap).

### Standalone Node Microbenchmark (`N = 20,000`, `presets.great`, preallocated pos/light arrays)

| Case | Baseline (`TS evaluateCore`) | With `point-kernel.wasm` | Speedup |
| --- | --- | --- | --- |
| Constant `timeS` (cl WASM on) | `1,312.6 ns` | `300.8 ns` | **`4.36x`** |
| Varying `timeS` every call (zero time-cache hits) | `1,437.7 ns` | `404.9 ns` | **`3.55x`** |
| vs full TS fallback (`workerd`, cl WASM off) | `1,600.6 ns` | `300.8 ns` | **`5.32x`** |

## Verification

- `node packages/worldgen/src/weather/wasm/point-build.ts --check`: PASS (`point-kernel.wasm: 3913 bytes <= 4096`).
- `biome check` on all 5 touched/added weather TS/test files: PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/weather/`: PASS (`4/4` files, `17/17` tests incl. `golden.test.ts`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: PASS (`64 passed | 1 skipped (65)` test files, `336 passed | 1 skipped (337)` tests).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm turbo typecheck lint --affected`: PASS (`4/4` packages).
- `pnpm --filter @arcward/web run build`: PASS (`built in 676ms`).
