# 2026-12-09 — Core Foundations Defensive Guards (`detmath`, `rng`, `ringspec`, `content`)

- **Agent:** `render-taa` (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/fix-core-foundations-detmath-ringspec-rng-content-guards` (`Refs #1644`)
- **Scope:** Defensive input/type/cycle/edge-case hardening and Node regression tests across `packages/detmath/src/`, `packages/rng/src/`, `packages/ringspec/src/`, and `packages/content/src/`, preserving bit-identical outputs on all valid finite inputs (`0` banned ops, `0` float reorders, `0` changes to `public.ts` / `index.ts` / `golden-cases.ts` / `packages/core` / `.github/` / `pnpm-lock.yaml`).

## What was done

1. **`packages/detmath/src/`:**
   - `bits.ts` (`scalbn`): added `if (Number.isNaN(n)) return Number.NaN;` in the non-normal exponent fallback branch (after the fast path `n in [-1022, 1023]`) so `scalbn(y, NaN)` returns `NaN` instead of silently zeroing the exponent bits.
   - `wasm/runtime.ts`: rejected plain arrays in `seedDetmathWasmModules`, and enforced `instanceof Float64Array` checks on inputs and `out` targets in `resolveUnaryOut` / `resolveBinaryOut`.
   - `basic.test.ts`, `wasm.test.ts`: added `scalbn` `NaN` exponent, batch null/array/`Float32Array` rejection, and `seedDetmathWasmModules([])` no-throw tests.

2. **`packages/rng/src/`:**
   - `pcg32.ts` (`Pcg32.range`): preserved `lo + span * u` bit-for-bit on finite spans; in the non-finite `span` branch, guarded `Number.isNaN(lo) || Number.isNaN(hi) -> NaN` and `lo === hi || u === 0 -> lo` so `(0, Infinity)` or `(Infinity, Infinity)` does not produce `NaN` via `0 * Infinity`.
   - `reference.test.ts`: exercised infinite/identical/`NaN` bounds in `Pcg32.range`.

3. **`packages/ringspec/src/`:**
   - `key.ts`: rejected arrays in `canonicalSpec`, `ringKey`, and `sectorSizeM`; added non-object/array check in `sectorSizeM`; added cyclic-reference detection (`WeakSet`) in `canonicalValue`.
   - `draw.ts` (`weighted`): guarded nullish/non-array `items` cleanly with `RangeError`.
   - `generate.ts`: rejected array `overrides` in `ringSpecFromSeed`; guarded non-array `range` in `quantiseCircumference`; normalized `-0` -> `+0` on `oceanFraction` (`-0` override yields `+0`).
   - `validate.ts`: rejected array specs in `specProblems`, guarded cyclic references (`WeakSet`) in `allFinite`, and checked nested `plates` / `orbit` / `artificial` / `atmosphere.tintRGB` before reading fields.
   - `ringspec.test.ts`: added coverage for array/cyclic/nullish rejections, `-0` `oceanFraction` normalization, and missing light sub-blocks.

4. **`packages/content/src/`:**
   - `schema-check.ts`: guarded cyclic schema graphs (`Set`) in `assertSupported` and nullish/non-object schemas in `checkSchema`.
   - `load.ts`, `life/load.ts`, `water/load.ts`: guarded nullish/non-object module maps, `loaded` inputs, and `refs` arrays in `loadContent`, `validateContent`, `loadPlantSpecies`, `validatePlantSpecies`, `loadWaterLooks`, `validateWaterLooks`, and `resolveWaterLook`.
   - `content.test.ts`, `life/plant-species.test.ts`, `water/water.test.ts`: added tests for cyclic schemas and nullish loaders/validators/resolvers.

## Checks

- `pnpm exec biome check packages/detmath/src packages/rng/src packages/ringspec/src packages/content/src`: PASS (`112` files)
- `tsc --noEmit` (`detmath`, `rng`, `ringspec`, `content`): PASS
- `@arcward/detmath` Node Vitest: `6/6` files (`72/72` tests) PASS
- `@arcward/rng` Node Vitest: `4/4` files (`29/29` tests) PASS
- `@arcward/ringspec` Node Vitest: `3/3` files (`30/30` tests) PASS
- `@arcward/content` Vitest: `4/4` files (`52/52` tests) PASS
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`)
