# 2026-12-09 — Harden `packages/noise/` Guards

- **Agent:** `render-taa` (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/fix-noise-guards` (`Refs #1644`)
- **Scope:** Defensive input/type/buffer guards and Node regression tests in `packages/noise/src/{lattice,fractal,wasm/runtime}.ts`, preserving bit-identical valid-input outputs (`0` banned Math/`**`/Date ops, `0` float reorders, `0` changes to `index.ts` / `golden-cases.ts` / `packages/core`).

## What was done

1. **`packages/noise/src/lattice.ts`:**
   - `wrap(x, 0)`: returns `x + 0` to normalize `-0` to `+0` cleanly while leaving finite values, `NaN`, and infinities unchanged.
   - `value2`, `gradient2`, `gradient2d`: rejected `Array.isArray(p)` in `Periodic2` validation.
2. **`packages/noise/src/fractal.ts`:**
   - `validateOctaves`: rejected `Array.isArray(o)` cleanly with `RangeError`.
3. **`packages/noise/src/wasm/runtime.ts`:**
   - Replaced `octaveEnd = o.octaves` default parameters with `octaveEnd?: number` + `o && typeof o === 'object' ? o.octaves : Number.NaN` in `fbm2Wasm`, `ridged2Wasm`, `fbm2Tile`, `ridged2Tile`, `fbm2Batch`, and `ridged2Batch` so nullish `Octaves` throw structured `RangeError` via `validateOctaves` instead of `TypeError`.
   - Added import/export signature validation (`matchesModuleSignature`) and array rejection in `seedNoiseWasmModules` so foreign/invalid modules cannot poison lazy instantiation.
   - Enforced `instanceof Float64Array` checks in `validateTileArgs` (`out`) and `evalBatchCore` (`xs`, `ys`, `outArg`).
4. **Tests (`noise.test.ts`, `wasm/wasm.test.ts`):**
   - Added Node regression assertions for `-0` `wrap(-0, 0)`, array `Octaves`/`Periodic2`, nullish `Octaves` across WASM scalar/tile/batch entry points, non-`Float64Array` buffers, and `seedNoiseWasmModules([])`.

## Checks

- `pnpm exec biome check --write packages/noise/src`: PASS (`15` files)
- `pnpm --filter @arcward/noise typecheck`: PASS
- `pnpm --filter @arcward/noise exec vitest run --project node`: PASS (`5/5` files, `52/52` tests)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`)
