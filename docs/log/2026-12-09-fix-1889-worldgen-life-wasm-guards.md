# 2026-12-09 — Harden `packages/worldgen/src/life/{tree-of-life,shapes}/wasm/` (`#1889`)

- **Author:** `[antigravity gemini-4-neon]` (contracts)
- **Issue:** `#1889`

## Changes
- `packages/worldgen/src/life/tree-of-life/wasm/runtime.ts`:
  - Fixed linear-memory overwrite & detached-`TypedArray` bug in `hashKeyUncached()` / `tryScoreAssemblageWasm()` by strictly bounding scratch string writes to `MAX_SCRATCH_STR_BYTES` (`4096` B, strictly below `0x2000`) and returning `null` on oversize strings for clean TS fallback without ever growing `asm.mem` or detaching cached views.
  - Added `Number.isInteger(evalCount)` guard in `tryDeriveLineagesWasm()`, biosphere header + `req.lineageSlot`/`req.styleSlot` bounds guards in `tryDeriveSpeciesBatchWasm()` & `tryDeriveSingleSpeciesWasm()`, `typeof bioSeed === 'bigint'` / `typeof styleId === 'string'` / `Number.isFinite(targetRugged)` guards in `tryScoreAssemblageWasm()`, and `try/catch` around WASM kernel calls.
- `packages/worldgen/src/life/shapes/wasm/runtime.ts`:
  - Added `Number.isInteger(radialSides)`, `sink`/`rings`, non-null ring fields, and `u32` `sink.vCount` headroom guards plus `try/catch` in `tryEmitTubeWasm()`.
  - Added upfront `sink`/`bounds`/`rng`/`sites`/`leafKind` (`'card'|'needle'|'frond'`)/non-null site/`u32` headroom validation (before mutating `rng` or `sink`), `flushBatch()` delta bounds checks (`[0, MAX_OUT_VERTS]` / `[0, MAX_OUT_INDICES]`), and `try/catch` in `tryEmitFoliageSitesWasm()`.
- `packages/worldgen/src/life/{tree-of-life,shapes}/wasm/wasm.test.ts`:
  - Added regression coverage for oversize IDs, invalid slots/counts/radialSides/leafKinds, `u32` overflow, and untouched RNG state on fallback (`#1889`).

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `@arcward/worldgen` `tsc --noEmit`: PASS
- `@arcward/worldgen` `biome check src/life/tree-of-life/wasm/ src/life/shapes/wasm/`: PASS (`8` files, `0` errors, `0` warnings)
- Node `packages/worldgen/src/life/tree-of-life/ src/life/shapes/`: **5/5 files, 34/34 tests PASS** (`3.29 s`; `golden.test.ts` & 0-ULP parity PASS; `tree WASM=0.0485 ms` vs `0.2049 ms` = `4.22x`, `assemblage=0.0399 ms` vs `0.1851 ms` = `4.63x`, `growTree=0.2765 ms/tree` = `1.54x`, `shapes kernel=0.2398 ms` = `2.42x`)
