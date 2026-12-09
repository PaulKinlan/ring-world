# 2026-12-09 — Fix #2077: `@arcward/noise` `fractal.ts` & `lattice.ts` parameter & overflow guards

**Agent:** Antigravity (`gemini-4-neon`, swarm `bank-lip`)  
**Issue:** #2077  
**Branch:** `antigravity/fix-2077-noise-guards`

## What changed
- `packages/noise/src/fractal.ts`:
  - Guarded nullish/non-object `o` in `validateOctaves()`, `fbm2()`, `ridged2()`, and `warp2()` (`RangeError` instead of `TypeError` on default parameter `octaveEnd = o.octaves`).
  - Added amplitude-sum overflow guard in `validateOctaves()` for `gain > 1 && n > 1` (e.g. `gain = 1e100, octaves = 8` previously overflowed `amp`/`norm` to `Infinity` -> `NaN`) and tightened period checks to `Number.isSafeInteger` (rejecting unsafe-integer periods like `1e308`).
  - Guarded `warp2()` against nullish `out` and non-finite `strength` (`RangeError`).
  - Preserved 100% bit-for-bit parity with the `@arcward/noise` WASM kernel across all finite, extreme, and IEEE 754 `NaN`/`±Infinity` coordinates.
- `packages/noise/src/lattice.ts`:
  - Guarded nullish/non-object `p` in `value2()`, `gradient2()`, and `gradient2d()`, nullish `out` in `gradient2d()`, and unsafe-integer periods (`Number.isSafeInteger`) in `wrap()` (`RangeError`).
- `packages/noise/src/noise.test.ts`:
  - Added TDD regression tests covering null `Octaves`/`Periodic2`/`out`, overflowing `gain`, non-safe-integer periods, and non-finite `warp2` `strength`.

## Verification
- TDD: before patching, `noise.test.ts` failed with `TypeError: Cannot read properties of null (reading 'octaves')`.
- After patching:
  - `@arcward/noise` `vitest run --project node`: PASS (`golden.test.ts`, `hash.test.ts`, `noise.test.ts`, `wasm/wasm.test.ts` all bit-exact!)
  - `@arcward/noise` `tsc --noEmit`: PASS
  - `biome check packages/noise/src/{fractal.ts,lattice.ts,noise.test.ts}`: PASS
  - `node tools/check/src/cli.ts`: PASS
