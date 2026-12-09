# 2026-12-09 — Fix `#1885` (`@arcward/worldgen` tree-of-life WASM scratch-string memory safety, slot/evalCount bounds & trap fallback)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Issue:** `#1885`
- **Branch:** `antigravity/fix-1885-worldgen-tree-of-life-wasm-guards`

## What changed

1. **`packages/worldgen/src/life/tree-of-life/wasm/runtime.ts`:**
   - **Fixed linear-memory overwrite & detached-view bug in `hashKeyUncached()` / `elemKeyCached()` / `tryScoreAssemblageWasm()`**: strings whose UTF-8 encoding exceeds `MAX_SCRATCH_STR_BYTES` (`4096`, keeping writes strictly inside `0x0100..0x1100 < 0x2000` assemblage tables) now return `null` instead of overwriting `0x2000+` tables or calling `rt.asm.mem.grow()` (which detached cached `keyLoArr`/`keyHiArr`/`baseFitArr` views mid-loop); callers fall back cleanly to pure TS.
   - **`tryDeriveLineagesWasm()`**: requires `Number.isInteger(evalCount)` (`NaN`/fractional counts previously bypassed `< 1 || > lineageCount` and threw `RangeError` at `new Array(evalCount)`) and validates `!bio || typeof bio.seed !== 'bigint'` in `canRunBiosphereInWasm()`.
   - **`tryDeriveSpeciesBatchWasm()` & `tryDeriveSingleSpeciesWasm()`**: validates `canRunBiosphereInWasm(biosphere)`, in-bounds integer `req.lineageSlot` (`0..lineages.length-1`) and `req.styleSlot` (`0..styles.length`), and `writeStyleSlot()` success.
   - **`tryScoreAssemblageWasm()` & `computeAssemblageAbundances()`**: validates `typeof bioSeed === 'bigint'`, `typeof styleId === 'string'`, finite `targetRugged` & `sp.climateAffinity.ruggedness`, `n > 0`, and finite `fitExp`/`rankExp`; wraps all WASM kernel invocations in `try/catch` returning `null` for transparent TS fallback.
2. **`packages/worldgen/src/life/tree-of-life/wasm/wasm.test.ts`:**
   - Added deterministic regression test covering oversized 10,000-byte species/style IDs (verifying zero `asm.mem` growth and bit-for-bit `provinceAssemblage` WASM/TS parity), `NaN`/fractional/`0` `evalCount`, OOB/negative `lineageSlot`/`styleSlot`, non-finite `targetRugged`/bad `bioSeed`, and empty/`NaN` `computeAssemblageAbundances()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/worldgen typecheck`: **PASS**
- `pnpm --filter @arcward/worldgen exec biome check .`: **PASS** (`269` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/life/tree-of-life/`: **PASS** (`2/2` files, `17/17` tests)
  - Golden hashes bit-exact (`{"small-familiar":"256bba90","orbital-lowg":"5c2d06f6","great-failing-alien":"ff575ca4"}`)
  - `tree`: `TS=0.1979ms -> WASM=0.0418ms (4.73x)` | `assemblage(6 styles)`: `TS=0.1711ms -> WASM=0.0308ms (5.55x)`
