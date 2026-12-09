# Session Log — 2026-12-09: `basalt-columns-v1` L0 WAT/WASM Kernel (`basalt-columns-wasm`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue Refs:** Refs #736, #2219
- **Branch:** `antigravity/perf-wasm-worldgen-basalt-columns-kernel`

## Summary

Added a zero-import, `<= 4,096 B` synchronous WebAssembly terrain kernel for `basalt-columns-v1` (`packages/worldgen/src/generators/basalt-columns-wasm/`), plus a minimal hook in `packages/worldgen/src/generators/basalt-columns-v1.ts`:

- `packages/worldgen/src/generators/basalt-columns-wasm/basalt-columns-kernel.wat` & `basalt-columns-kernel.wasm` (**2,902 B <= 4,096 B**, 0 imports, static 2-page / 128 KiB linear memory, 0 `memory.grow`):
  - Evaluates separable `67x67` lattice `fbm2` (`macroFbm`, `detailFbm`) across `0..16` octaves with `toI32` (`i32.wrap_i64(i64.trunc_f64_s)`) and column fade/offset reuse.
  - Fuses 1-octave `stackRidge` (`ridged2`) and `stackFbm` (`fbm2`) into a single shared-lattice `$evalStackField` pass producing `stackField = stackRidge * 0.58 + (stackFbm * 0.5 + 0.5) * 0.42` in `BUF_C` while preserving `2`-page memory limits.
  - Evaluates the complete `67x67` heights, exact `minH`/`maxH`, and `65x65` materials (`water`, `sand`, `grass`, `rock`) in a single zero-allocation `evalBasaltColumnsTile` WASM call across all open-ring and closed-cylinder presets (including `presets.great`).
- `packages/worldgen/src/generators/basalt-columns-wasm/runtime.ts`, `bytes.ts`, `build.ts`:
  - Pure-JS `B64_LUT` decoder (zero `atob`/`Buffer`), lazy `WebAssembly.Module` + 2-page `WebAssembly.Instance`, seed/octave-keyed `H0` caching, finite/period/coordinate runtime guards (using integer `<<` without `**`), transparent pure-TS fallback when `WebAssembly === undefined`, and independent output buffers per call.
- `packages/worldgen/src/generators/basalt-columns-wasm/wasm.test.ts`:
  - Verifies binary size (`<= 4,096 B`), 0 imports, static `<= 2`-page memory (`0` `memory.grow`), `build.ts --check`, `WebAssembly === undefined` pure-TS fallback, `0`-ULP `Float32Array` & `Uint8Array` + `<= 1e-12` `minH`/`maxH` parity across open rings (`presets.small`, `presets.medium`, `presets.great`, sea-stacks/headlands/plateaus, odd periods, non-zero phase) and closed cylinders, `-0` / `NaN` / guard parity, buffer independence, and Rule-9 `measureBudget` (`10x` cap).

## Measurements & Checks

- `node packages/worldgen/src/generators/basalt-columns-wasm/build.ts --check`: PASS (`2902 B <= 4096 B`).
- `biome check` on `basalt-columns-v1.ts` and `basalt-columns-wasm/*`: PASS (`5` files, `0` diagnostics).
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: PASS (`0` errors).
- `pnpm --filter @arcward/tool-check test`: `10/10` files, `60/60` tests PASS (incl. `wasm-and-dom` + `ui-hygiene`).
- Rule-9 `@arcward/perfkit` `measureBudget` (`basalt-columns-wasm/wasm.test.ts` + `mesa-basalt.test.ts`, `2/2` files `8/8` tests PASS):
  - `basalt-columns-wasm`: L0 tile `0.302 ms` (`normalisedMs = 0.302 ms`, `runnerFactor = 1.00`, ~`31.6x` vs TS `9.539 ms`, Rule-9 10x cap `< 20 ms`).
  - `mesa-basalt.test.ts` (`basalt-columns-v1` L0 tile): `0.28 ms` (`normalisedMs`, `runnerFactor = 1.00`, cap `< 200 ms`).
- Full `@arcward/worldgen` `--project node` suite: `88 passed | 1 skipped (89)` (`472 passed | 1 skipped (473)`, pre-existing skip in `src/overview/picture.test.ts`).
- `pnpm --filter @arcward/web run build` (`875ms`) + `#8544` IP grep clean (`0` hits).
