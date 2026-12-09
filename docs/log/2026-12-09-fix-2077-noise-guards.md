# 2026-12-09 — Fix #2077: `@arcward/noise` `fractal.ts` & `lattice.ts` parameter & overflow guards

**Agent:** Antigravity (`gemini-4-neon`, swarm `bank-lip`)  
**Issue:** #2077  
**Branch:** `antigravity/fix-2077-noise-guards`

## What changed
- `packages/noise/src/fractal.ts`:
  - Guarded nullish/non-object `o` in `validateOctaves()`, `fbm2()`, `ridged2()`, and `warp2()` (`RangeError` instead of `TypeError` on default parameter `octaveEnd = o.octaves`).
  - Added amplitude-sum overflow guard in `validateOctaves()` for `gain > 1 && n > 1` (e.g. `gain = 1e100, octaves = 8` previously overflowed `amp`/`norm` to `Infinity` -> `NaN`).
  - Preserved `Number.isInteger` period acceptance (keeping `1e20` period compatibility with `#1919`'s WASM parity tests).
  - Guarded `warp2()` against nullish `out` and non-finite `strength` (`RangeError`).
  - Preserved 100% bit-for-bit parity with the `@arcward/noise` WASM kernel across all finite, extreme, and IEEE 754 `NaN`/`±Infinity` coordinates.
- `packages/noise/src/lattice.ts`:
  - Guarded nullish/non-object `p` in `value2()`, `gradient2()`, and `gradient2d()`, and nullish `out` in `gradient2d()` (`RangeError`).
- `packages/noise/src/noise.test.ts`:
  - Added TDD regression tests covering null `Octaves`/`Periodic2`/`out`, overflowing `gain`, non-finite `warp2` `strength`, and large integer period (`1e20`) compatibility.

## Verification
- TDD: before patching, `noise.test.ts` failed with `TypeError: Cannot read properties of null (reading 'octaves')`.
- After patching:
  - `@arcward/noise` `vitest run --project node`: PASS (`golden.test.ts`, `hash.test.ts`, `noise.test.ts`, `wasm/wasm.test.ts` all bit-exact!)
  - `@arcward/noise` `tsc --noEmit`: PASS
  - `biome check packages/noise/src/{fractal.ts,lattice.ts,noise.test.ts}`: PASS
  - `node tools/check/src/cli.ts`: PASS
