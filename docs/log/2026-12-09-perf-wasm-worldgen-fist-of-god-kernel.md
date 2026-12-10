# Session Log — 2026-12-09: `fist-of-god-v1` L0 WAT/WASM Kernel (`fist-of-god-wasm`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue Refs:** Refs #736, #2219
- **Branch:** `antigravity/perf-wasm-worldgen-fist-of-god-kernel`

## Summary

Added a zero-import, `<= 4,096 B` synchronous WebAssembly terrain kernel for `fist-of-god-v1` (`packages/worldgen/src/generators/fist-of-god-wasm/`), plus a minimal hook in `packages/worldgen/src/generators/fist-of-god-v1.ts`:

- `packages/worldgen/src/generators/fist-of-god-wasm/fist-of-god-kernel.wat` & `fist-of-god-kernel.wasm` (**4,075 B <= 4,096 B**, 0 imports, static 2-page / 128 KiB linear memory, 0 `memory.grow`):
  - Evaluates separable `67x67` lattice `fbm2` (`macroFbm`, `detailFbm`) and `ridged2` (`ridgeVal`) across `0..16` octaves with column-level coordinate/fade caching and `toI32` (`i32.wrap_i64(i64.trunc_f64_s)`).
  - Includes bit-exact Veltkamp-split `$dhypot` and bounded `|x| <= pi/4` `$smallSin`/`$smallCos` (`|twist| <= 0.486 < pi/4`) for `fieldsOnly = 0` single-call interior tile evaluation (all `67x67` heights, `minH`/`maxH`, `65x65` materials).
  - Uses `fieldsOnly = 1` when any row enters the flanking rim/cap ridge envelope (`|uNorm| > 0.65` open / `0.74` caps), computing all `3` noise grids in WASM and completing `dsinBatch` + tile blending in pre-allocated TypeScript scratch buffers with zero per-call heap scratch allocations.
- `packages/worldgen/src/generators/fist-of-god-wasm/runtime.ts` & `bytes.ts` & `build.ts`:
  - Pure-JS `B64_LUT` decoder (zero `atob`/`Buffer`), lazy `WebAssembly.Module` + 2-page `WebAssembly.Instance`, seed/octave-keyed `H0` caching, full finite/period/coordinate runtime guards, transparent pure-TS fallback when `WebAssembly === undefined`, and independent output buffers per call.
- `packages/worldgen/src/generators/fist-of-god-wasm/wasm.test.ts`:
  - Verifies binary size (`<= 4,096 B`), 0 imports, static `<= 2`-page memory (`0` `memory.grow`), `build.ts --check`, `WebAssembly === undefined` pure-TS fallback, `0`-ULP `Float32Array` & `Uint8Array` + `<= 1e-12` `minH`/`maxH` parity across open rings (interior + rim flanks, `presets.small`, `presets.medium`, `presets.great`, odd periods, spire summit) and closed cylinders (incl. `islandThree` non-PoT `L7 ts=2`), `-0` / `NaN` / guard parity, buffer independence, and Rule-9 `measureBudget` (`10x` cap).

## Measurements & Checks

- `node packages/worldgen/src/generators/fist-of-god-wasm/build.ts --check`: PASS (`4075 B <= 4096 B`).
- `biome check` on `fist-of-god-v1.ts` and `fist-of-god-wasm/*`: PASS (`0` diagnostics).
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: PASS (`0` errors).
- Rule-9 `@arcward/perfkit` `measureBudget` (`fist-of-god-wasm/wasm.test.ts`, after final `**` -> `<<` edit):
  - Targeted run: interior L0 tile `0.647 ms` (`normalisedMs = 0.647 ms`, `runnerFactor = 1.00`, ~`22.5x` vs TS `14.568 ms`), rim-flank L0 tile `2.270 ms` (`normalisedMs = 2.270 ms`, cap `< 20 ms`); `fist-of-god-v1.test.ts` `5/5` (`0.75 ms`).
  - Full `@arcward/worldgen` `--project node` suite: `88 passed | 1 skipped (89)` (`472 passed | 1 skipped (473)`, pre-existing skip in `src/overview/picture.test.ts`).
- `pnpm --filter @arcward/tool-check test`: `10/10` files, `60/60` tests PASS (incl. `wasm-and-dom` + `ui-hygiene`).
- `pnpm --filter @arcward/web run build` (`981ms`) + `#8544` IP grep clean (`0` hits).
