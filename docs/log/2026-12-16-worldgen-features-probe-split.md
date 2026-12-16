# Session log: modularize `packages/worldgen/src/features/probe.ts` (#7048)

- **Date:** 2026-12-16
- **Issue:** #7048 (Refs #5374)
- **Branch:** `antigravity/split-features-probe-7048`

## Summary

Split `packages/worldgen/src/features/probe.ts` (`1,037 -> 38` LOC) into cohesive, strictly acyclic `<= 600` LOC submodules and graduated `packages/worldgen/src/features/probe.ts` (`-1,037` cap LOC) from `tools/check/src/ratchets/god-files-allowlist.json`:

- `probe-coords.ts` (`217` LOC): constants (`EYE_HEIGHT_M`, `WALK_CELL_M`, `MAX_STANDABLE_SLOPE`, `SECTOR_ID_OFFSET`, `WALK_ROW_STRIDE`), coordinate wrapping (`normaliseRingPos`, `makeNormPos`, `posToAbsS`, `shortestDeltaS`), terrain/stencil evaluation (`heightAtAbs`, `baseHeightAtAbsTs`, `baseHeightAtAbs`, `evalStencilHeightsInto`), `computeNameSeed`, and `StandableProbe`.
- `probe-standable.ts` (`234` LOC): `probeStandableAbs`, `snapToStandableNearTs`, and `snapToStandableNear` preserving zero-leak transient scratch buffers and WASM `snapFindBaseCandidateWasm` fast path.
- `probe-vista.ts` (`245` LOC): `evalVistaEye17Ts`, `evalVistaEye17`, `StencilAnalysis`, and `analyseStencil` preserving WASM `evalVistaEye17Wasm` fast path.
- `probe-water.ts` (`330` LOC): `WaterfallCandidate`, `collectBlockWaterfalls`, `findCellWaterfall` (sharing `buildWaterfallCandidateIfValid` + `resolveCarveSegCap`), `probeAdjacentWaterM`, `scoreShoreFeature`, and `scoreWaterfallFeature`.
- `probe.ts` (`38` LOC): public facade preserving 100% of value & type exports.
- `probe-dag.test.ts` (`82` LOC): locks exact value export surface (`25/25` runtime exports), `<= 600` LOC ceiling across all `probe*.ts` files, and strictly acyclic import DAG.
- `apps/web/dev/rolldown-chunks.ts`: verified `features[\\/]` matches all `probe*.ts` submodules into `boot-worldgen` with zero changes needed.

## Checks & Budgets

- Targeted `packages/worldgen/src/features/`: `9 passed (9)` files, `48 passed (48)` tests (`4.13s`), including `features-wasm` (`grid=4.05x`, `vista24=3.10x`, `snap64=5.34x`), `features-density` (`200/200` within 250 m), `featuresNear warm: 2.487 us` (budget `20 us`), and `probe-dag.test.ts` `2/2` (`3ms`).
- `pnpm --filter @arcward/worldgen typecheck`, `pnpm exec biome check` (`35` files), and `node tools/check/src/cli.ts --skip-bundle-budget` (`24/24` repo checks, `0` dead-code issues, `-1,037` god-files cap LOC): passed.
- **Stage-1 off-GPU check (`95d0b3a63`):** `env -u CI pnpm check --strict --browser=none` passed in `101 s` (`repo checks` `24/24`, `Tasks: 20/20` in `94.1 s`, `@arcward/worldgen:test:node` `185 passed | 1 skipped (186)` / `1074 passed | 1 skipped (1075)`, `src/features/` `9/9` `48/48`, `bundle-budget: passed`).
- **Stage-2 full check (`origin/main@2e123276d` merged):** ran `pnpm install --frozen-lockfile && env -u CI pnpm check` (affected Node + `@arcward/worldgen` Chromium/WebGPU browser suites) on the final PR #7049 head, recorded on PR #7049.
