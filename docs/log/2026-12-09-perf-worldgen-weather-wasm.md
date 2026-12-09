# 2026-12-09 — `perf-worldgen-weather-wasm` (`#1388`)

**Tool / Model:** `[antigravity gemini-flash-next]`  
**Issue:** `#1388` (`[perf] WAT/WASM band kernel for worldgen sampleWeatherBand(1024x32)`)  

## What Was Built

Accelerated `sampleWeatherBand(ctx, width, height, timeS, outCloud, outPrecip)` in `packages/worldgen/src/weather/field.ts` with a synchronous `<= 4,096 B` zero-import WAT/WASM band kernel (`packages/worldgen/src/weather/wasm/**`) while preserving `sampleWeatherBandTs` intact as an automatic `workerd`/no-JIT scalar fallback:

- **`packages/worldgen/src/weather/wasm/weather-band-kernel.wat` & `weather-band-kernel.wasm`:**
  - Compiles via `wat2wasm` to **`1,142 bytes`** (`<= 4,096 B` synchronous `new WebAssembly.Module` cap).
  - `fillColLut(width, ns, invWidth, colAPtr, colBPtr, colFxPtr)`: precomputes bilinear column indices & wrap boundaries once per `(width, ns)` instead of recomputing per row.
  - `evalWeatherBand(...)`: evaluates rim proximity, bilinear `climate.rain` (`Float32 -> Float64` widened once on ring change), wetness clamping, cloud cover, precipitation thresholds, and bit-exact IEEE-754 half-toward-`+inf` `[0..255]` `Math.round` rounding across all rows directly in growable linear memory.
- **`packages/worldgen/src/weather/wasm/build.ts` & `bytes.ts`:** Reproducible `.wat -> .wasm -> base64 bytes.ts` build script and `--check` parity verifier enforcing the `4,096 B` limit.
- **`packages/worldgen/src/weather/wasm/runtime.ts` & `packages/worldgen/src/weather/field.ts`:**
  - `tryAcquireWeatherBandSynBuffer` returns a direct `Float64Array` view inside Wasm linear memory so `fbm2Tile` writes synoptic noise zero-copy straight into the kernel buffer, and caches `climate.rain` uploads + column LUT across repeated calls.
  - `tryEvalWeatherBandWasm` copies resulting `cloud`/`precip` byte planes via single `Uint8Array.prototype.set` calls.
  - Falls back automatically to `sampleWeatherBandTs` when dynamic `WebAssembly.Module` is unavailable or `setWeatherBandWasmDisabled(true)` is set.
- **`packages/worldgen/src/weather/wasm/wasm.test.ts`:** Verifies `1,142 B <= 4,096 B`, `WebAssembly.validate`, exact binary parity with committed `.wasm`, bit-for-bit `[0..255]` output byte parity with `sampleWeatherBandTs` across all 5 ring presets and edge dimensions (`0×32`, `1×1`, `1024×1`, `128×8`, `256×16`, `1024×32`, negative/large `timeS`), and `measureBudget` performance budget (`0` raw `performance.now()`).

## Verification & Measurements (`antigravity/perf-1388-worldgen-weather-wasm`)

- **WASM parity & build check:** `node packages/worldgen/src/weather/wasm/build.ts --check` — `weather-band-kernel.wasm: 1142 bytes (<= 4096)`, PASS.
- **Targeted weather suite (isolated run):** `vitest run src/weather/weather.test.ts src/weather/wasm/wasm.test.ts src/weather/golden.test.ts` — `3/3` files (`12/12` tests) PASS:
  - `wasm.test.ts`: `1024x32` **`WASM=0.3734 ms` (`norm 0.3734 ms`, `factor=1.00`) vs `TS=1.8435 ms` (`4.94x faster`, target `< 0.60 ms`, Rule-9 CI 10× cap `6.0 ms`)**.
  - `weather.test.ts`: `sampleWeatherBand(1024x32): 0.37 ms (0.37 ms norm, runner 1.00)`.
- **Biome:** `pnpm exec biome check --write packages/worldgen/src/weather/` — `Checked 11 files`, PASS.
- **Repo invariants:** `node tools/check/src/cli.ts` — `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions`.
- **Workspace typecheck & lint:** `pnpm turbo run typecheck lint --affected` — `6/6` tasks successful.
- **Full `@arcward/worldgen` Node suite:** `pnpm --filter @arcward/worldgen exec vitest run --project node` — `46 passed | 1 skipped (47)` files, `261 passed | 1 skipped (262)` tests (`1` pre-existing skipped test in `src/overview/picture.test.ts`; `wasm.test.ts`: `WASM=0.4017 ms`, `norm 0.2437 ms`, `factor 1.70`, `TS=1.8196 ms`, `4.53x faster`; `weather.test.ts`: `0.42 ms`, `0.08 ms norm`).
- **Web build smoke check:** `pnpm --filter @arcward/web build` — succeeded cleanly (`477ms`).
