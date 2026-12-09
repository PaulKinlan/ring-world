# 2026-12-09 — Harden `packages/worldgen/src/life/shapes/wasm/` (`#1889`)

- **Author:** `[antigravity gemini-4-neon]` (contracts)
- **Issue:** `#1889`

## Changes
- `packages/worldgen/src/life/shapes/wasm/runtime.ts`:
  - Added `Number.isInteger(radialSides)`, `sink`/`rings`, non-null ring fields, and `u32` `sink.vCount` headroom guards plus `try/catch` in `tryEmitTubeWasm()`.
  - Added upfront `sink`/`bounds`/`rng`/`sites`/`leafKind` (`'card'|'needle'|'frond'`)/non-null site/`u32` headroom validation (before mutating `rng` or `sink`), `flushBatch()` delta bounds checks (`[0, MAX_OUT_VERTS]` / `[0, MAX_OUT_INDICES]`), and `try/catch` in `tryEmitFoliageSitesWasm()`.
- `packages/worldgen/src/life/shapes/wasm/wasm.test.ts`:
  - Added regression coverage for non-integer `radialSides` (`NaN`, `4.5`), `u32` vertex-count overflow, unknown `leafKind`, null sites/bounds, and untouched RNG state on fallback (`#1889`).

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `@arcward/worldgen` `tsc --noEmit`: PASS
- `@arcward/worldgen` `biome check src/life/shapes/wasm/`: PASS (`4` files, `0` issues)
- Node `packages/worldgen/src/life/shapes/`: **3/3 files, 17/17 tests PASS** (`golden.test.ts` & 0-ULP parity PASS; `growTree` WASM `1.54x`, `shapes kernel` WASM `2.42x`)
