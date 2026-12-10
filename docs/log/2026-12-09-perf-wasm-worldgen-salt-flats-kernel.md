# Session Log — 2026-12-09: `salt-flats-v1` L0 WAT/WASM Kernel (`salt-flats-wasm`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue Refs:** Refs #736, #2219
- **Branch:** `antigravity/perf-wasm-worldgen-salt-flats-kernel`

## Summary

Added a zero-import, `<= 4,096 B` synchronous WebAssembly terrain kernel for `salt-flats-v1` (`packages/worldgen/src/generators/salt-flats-wasm/`), plus a minimal hook in `packages/worldgen/src/generators/salt-flats-v1.ts`:

- `packages/worldgen/src/generators/salt-flats-wasm/salt-flats-kernel.wat` & `salt-flats-kernel.wasm` (**4,020 B <= 4,096 B**, 0 imports, static 2-page / 128 KiB linear memory `initial=2 max=2`, 0 `memory.grow`):
  - Evaluates separable `67x67` lattice `fbm2` (`macroFbm`, `saltMicroH`) across `0..16` octaves with `toI32` (`i32.wrap_i64(i64.trunc_f64_s)`) and column fade/offset reuse.
  - Fuses 1-octave `broadFbm` (`fbm2`) and `broadRidge` (`ridged2`) into a single shared-lattice `$evalRidgeField` pass producing `ridgeField = broadFbm * 0.58 + broadRidge * 0.42` in `BUF_C` within `2` static pages.
  - Evaluates bit-exact fdlibm unified `$dtrig` (`dsin`/`dcos`) for brine-pan waves inside `evalSaltFlatsTile` and outputs the complete `67x67` heightfield, exact `minH`/`maxH`, and `65x65` materials (`water`, `sand`, `rock`, `snow`) in a single zero-allocation WASM call across all presets (including `presets.great`).
- `packages/worldgen/src/generators/salt-flats-wasm/runtime.ts`, `bytes.ts`, `build.ts`:
  - Pure-JS `B64_LUT` decoder, lazy `WebAssembly.Module` + 2-page `WebAssembly.Instance`, seed/octave-keyed `H0` caching, integer `<<` runtime bounds guards, pure-TS fallback (`WebAssembly === undefined`), and independent output buffers per call.
- `packages/worldgen/src/generators/salt-flats-wasm/wasm.test.ts`:
  - Verifies binary size (`<= 4,096 B`), 0 imports, static `<= 2`-page memory (`0` `memory.grow`), `build.ts --check`, pure-TS fallback, `0`-ULP `Float32Array` & `Uint8Array` + `<= 1e-12` `minH`/`maxH` parity across open rings (`presets.small`, `presets.medium`, `presets.great`, alt phase/period) and closed cylinders (incl. non-PoT `L7 ts=2`), `-0` / `NaN` / guard parity, buffer independence, and Rule-9 `measureBudget`.

## Measurements & Checks

- `node packages/worldgen/src/generators/salt-flats-wasm/build.ts --check`: PASS (`4020 B <= 4096 B`).
- `biome check` on `salt-flats-v1.ts` and `salt-flats-wasm/*`: PASS (`5` files, `0` diagnostics).
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: PASS (`0` errors).
- `pnpm --filter @arcward/tool-check test`: `10/10` files, `60/60` tests PASS (incl. `wasm-and-dom` + `ui-hygiene`).
- Rule-9 `@arcward/perfkit` `measureBudget` (`salt-flats-wasm/wasm.test.ts` + `salt-tepui.test.ts`, `2/2` files `9/9` tests PASS):
  - `salt-flats-wasm`: L0 tile `0.379 ms` (`normalisedMs = 0.379 ms`, `runnerFactor = 1.00`, ~`24.4x` vs TS `9.251 ms`, Rule-9 10x cap `< 20 ms`).
  - `salt-tepui.test.ts` (`salt-flats-v1` L0 tile): `0.39 ms` (`normalisedMs`, `runnerFactor = 1.00`, cap `< 200 ms`).
- Full `@arcward/worldgen` `--project node` suite: `89 passed | 1 skipped (90)` (`478 passed | 1 skipped (479)`, pre-existing skip in `src/overview/picture.test.ts`).
- `pnpm --filter @arcward/web run build` (`874ms`) + word-boundary `#8544` IP grep clean (`0` hits).
