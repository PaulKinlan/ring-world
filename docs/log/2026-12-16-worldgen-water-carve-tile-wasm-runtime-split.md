# Session log: modularize `packages/worldgen/src/water/carve/tile-wasm/runtime.ts` (#7021)

- **Date:** 2026-12-16
- **Issue:** #7021 (Refs #5374)
- **Branch:** `antigravity/split-carve-tile-wasm-7021`

## Summary

Split `packages/worldgen/src/water/carve/tile-wasm/runtime.ts` (`1,307 -> 147` LOC) into 7 cohesive, strictly acyclic `<= 600` LOC submodules and graduated `packages/worldgen/src/water/carve/tile-wasm/runtime.ts` (`-1,307` cap LOC) from `tools/check/src/ratchets/god-files-allowlist.json`:

- `runtime-wasm.ts` (`197` LOC): bounded 13-page (`4` gully-lake + `9` seg) WASM module/instance cache, `1,000 ms` `createWasmIdleController` linear-memory disposal (`disposeTileCarveWasmInstances`), shared layout constants, `CarveTileResult` type, and fallback toggles.
- `runtime-scratch.ts` (`147` LOC): reusable typed-array per-tile scratch buffers (`0` per-tile allocations), `nextSegStamp`, `relS`, `fineGridBlockAt`, `lakeNearEdge`, `buildF64Runs`, and `buildValidI32Runs`.
- `runtime-gullies.ts` (`173` LOC): Stage-1 gully dispatch (`applyFineGullies`, `applyCoarseGullies`) with deduplicated `dispatchGullyRuns`.
- `runtime-segments.ts` (`276` LOC): Stage-2 segment bucket clipping and batching (`runBlockSegments`, `runSparseBlockSegments`, `packSegment`).
- `runtime-lakes.ts` (`392` LOC): Stage-3 2x2 bilinear lake stencil batching (`applyFineLakes`, `applyCoarseProvinceLakes`, `flushLakeBatch`).
- `runtime-finalize.ts` (`145` LOC): Stage-4 output extraction, 3+ contributor `carveInSet` tie-breaker (`ovCount > 0`), and `touchTileCarveWasmIdle()`.
- `runtime.ts` (`147` LOC): public facade preserving 100% of value & type exports + `carveTileGridWasm` orchestrator.
- `runtime-dag.test.ts` (`64` LOC): locks exact value export surface, `<= 600` LOC cap across all `tile-wasm/*.ts` files, and strictly acyclic relative import DAG.

## Checks & Budgets

- Targeted `packages/worldgen/src/water/carve/tile-wasm/`: `2 passed (2)` files, `7 passed (7)` tests (`1.54s`), including 0-ULP parity across all 5 ring classes, `1,000 ms` idle linear-memory disposal (`13 * 65,536 -> 0` bytes), adversarial 3+ overlap tie-breaker, export/LOC/DAG invariants, and Rule-9 budgets (`small`: `L0 river=0.337 ms`, `L12=0.488 ms`; `great`: `L0 river=0.546 ms`, `L12=0.427 ms`, `factor=1.00`).
- `pnpm --filter @arcward/worldgen typecheck`: passed.
- `pnpm exec biome check`: passed.
- **Stage-1 off-GPU check (`0f253d82d`):** `env -u CI pnpm check --strict --browser=none` passed in `115 s` (`repo checks: passed in 5.4 s`, `Tasks: 20/20`, `@arcward/worldgen:test:node` `183 passed | 1 skipped (184)` / `1070 passed | 1 skipped (1071)`, `bundle-budget: passed`).
- **Stage-2 full check (`origin/main@6a79304ce` merged):** ran `pnpm install --frozen-lockfile && env -u CI pnpm check` (including affected Node + `@arcward/worldgen` Chromium/WebGPU browser suites) on the final PR #7022 head, recorded on PR #7022.
