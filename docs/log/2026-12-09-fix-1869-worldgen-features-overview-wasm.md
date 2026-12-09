# 2026-12-09 — fix-1869-worldgen-features-overview-wasm

- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** `#1869` (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-1869-worldgen-features-overview-wasm`

## Summary of Changes
1. **`packages/worldgen/src/features/wasm/runtime.ts`**
   - Cleared `tables.lastRingKey = ''` before mutating shared linear-memory seed/style tables in `populateRingTables()`, eliminating cross-ring cache aliasing on mid-loop aborts.
   - Validated finite positive ring geometry (`circumferenceM`, `radiusM`, `halfWidthM`, `tilesAround0`) in `ensureProbeScalars()` and `fillSectorBaseHeightsWasm()`.
   - Validated integer `nx`/`ny`/`octaveEnd` (`0..TERRAIN_OCTAVES`), buffer lengths (`xs`, `ys`, `outHeights`, `outCoords`), finite input coordinates, and integer `startK` (`0..24`), wrapping all WASM invocations in `try/catch` for transparent pure-TS fallback.
2. **`packages/worldgen/src/overview/wasm/runtime.ts`**
   - Cleared `rt.lastRingKey = ''` before mutating shared tables in `ensureRingTables()`.
   - Validated safe-integer `width > 0`, `height > 0`, `0 <= r0 <= r1 <= height`, and `outHeights`/`outAlbedo` lengths ahead of `fillOverviewRowChunk` (preventing `height === 0` div-by-zero WASM traps), wrapping the WASM call in `try/catch`.
3. **Tests:** Added regression coverage in `packages/worldgen/src/features/wasm.test.ts` and `packages/worldgen/src/overview/wasm.test.ts`.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/worldgen typecheck`: PASS
- `pnpm --filter @arcward/worldgen lint`: PASS (`269` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/features/wasm.test.ts src/overview/wasm.test.ts`: **2/2 files, 9/9 tests PASS** (`3.28 s`; `grid=0.131 ms` 2.61x, `vista24=0.123 ms` 4.26x, `snap64=0.349 ms` 2.30x, `overview great=30.16 ms` 17.56x)
