# 2026-12-08 — Fix #734 (`packages/noise` octave/gain/wrap guards and `packages/detmath` module-seed validation)

**Agent:** `[antigravity gemini-4-neon]` (swarm worker `@terrain-fix`)
**Issue:** #734 (`bug`, `found`, `size-S`)
**Branch:** `antigravity/fix-734-noise-detmath-guards`

## Summary

Proactive audit of `packages/rng/src/**` (audited clean), `packages/noise/src/**`, and `packages/detmath/src/**`:

1. **`packages/noise/src/fractal.ts`**:
   - Added `validateOctaves(o, start, end)` in `fbm2` and `ridged2` (run once per call outside inner loops, preserving bit-identical outputs on all valid inputs): rejects non-integer/`< 1`/`> MAX_OCTAVES` `o.octaves` (preventing `Infinity` infinite loops and `0 / 0` `NaN`), rejects negative/`NaN`/non-integer/inverted/out-of-range `[octaveStart, octaveEnd)` (preventing OOB `cacheStart` reads into neighbouring seeds), and rejects non-finite or `<= 0` `o.gain`.
   - Added `out.length < 3` `RangeError` guard in `warp2`.
2. **`packages/noise/src/lattice.ts`**:
   - Added negative / non-finite `period` `RangeError` guard in `wrap(x, period)` and `out.length < 3` `RangeError` guard in `gradient2d`.
3. **`packages/detmath/src/wasm/runtime.ts`**:
   - Hardened `seedDetmathWasmModules` to ignore non-object inputs and non-`WebAssembly.Module` fields so malformed worker messages cannot permanently poison lazy Wasm compilation.
4. **Tests**:
   - Added regression tests in `packages/noise/src/noise.test.ts` and `packages/detmath/src/wasm-lazy.test.ts`; all golden tests in `@arcward/noise` and `@arcward/detmath` remain bit-identical.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/noise run typecheck` & `lint`: PASS (`tsc --noEmit`, `biome check` 16 files, 0 errors)
- `pnpm --filter @arcward/noise exec vitest run --project node`: **3/3** files, **39/39** tests PASS (`golden/noise.json` bit-identical)
- `pnpm --filter @arcward/detmath run typecheck` & `lint`: PASS (`tsc --noEmit`, `biome check` 33 files, 0 issues)
- `pnpm --filter @arcward/detmath exec vitest run --project node`: **6/6** files, **68/68** tests PASS (`golden.test.ts`, `wasm.test.ts`, `wasm-lazy.test.ts`, `accuracy.test.ts` all bit-identical)
