# Session log: modularize `packages/worldgen/src/ecology/grid.ts` (#7027)

- **Date:** 2026-12-16
- **Issue:** #7027 (Refs #5374)
- **Branch:** `antigravity/split-ecology-grid-7027`

## Summary

Split `packages/worldgen/src/ecology/grid.ts` (`1,228 -> 24` LOC) into 6 cohesive, strictly acyclic `<= 600` LOC submodules and graduated `packages/worldgen/src/ecology/grid.ts` (`-1,228` cap LOC) from `tools/check/src/ratchets/god-files-allowlist.json`:

- `grid-types.ts` (`114` LOC): shared interfaces (`EcologyGrid`, `EcologyStepConfig`, `CreateEcologyGridOptions`, `SampleEcologyOptions`, `RingSpec`), Q0.16 fixed-point math helpers (`mulQ16`, `scaleQ16`), `validateStepScale`, and `ecologyCellIndex`.
- `grid-scratch.ts` (`101` LOC): reusable module-level zero-allocation typed-array scratch buffers, `ensureLinkIntakeScratch`, `ensureColScratch`, and `fillColDynSuit`.
- `grid-step.ts` (`532` LOC): `stepEcologyCols`, `stepEcologyColsTs`, `commitEcologyStep`, and `stepEcologyGrid` (WASM fast path + exact integer TS reference path).
- `grid-create.ts` (`355` LOC): `createEcologyGrid`, `createEcologyGridTs`, static suitability calculation, province seeding, and WASM/TS warmup.
- `grid-ops.ts` (`162` LOC): `applyCellDelta`, `setCellDamage`, `sampleEcologyInto`, and `totalSpeciesMass`.
- `grid.ts` (`24` LOC): public facade preserving 100% of value & type exports.
- `grid-dag.test.ts` (`68` LOC): locks exact value export surface, `<= 600` LOC ceiling across all `grid*.ts` files, and strictly acyclic relative import DAG.

## Checks & Budgets

- Targeted `packages/worldgen/src/ecology/`: `9 passed (9)` files, `56 passed (56)` tests (`3.84s`), including `ecology full-ring step (6538x8 = 52304 cells x 32 sp): 10.1 ms` (`9.2 ms norm`), WASM `20.93x` speedup over pure TS, `init-wasm` `11.11x-15.14x`, `seed-wasm` `2.95x`, `migration-wasm` `5.29x-8.98x`, and `grid-dag.test.ts` `2/2` (`3ms`).
- `pnpm --filter @arcward/worldgen typecheck` & `pnpm exec biome check`: passed (`0` warnings).
- `node tools/check/src/cli.ts --skip-bundle-budget`: `24/24` repo checks passed (`0` dead-code issues, `-1,228` god-files cap LOC).
- **Stage-1 off-GPU check (`f52d6dd4e`):** `env -u CI pnpm check --strict --browser=none` passed in `100 s` (`repo checks` `24/24` in `5 s`, `Tasks: 20/20`, `@arcward/worldgen:test:node` `183 passed | 1 skipped (184)` / `1070 passed | 1 skipped (1071)`, `src/ecology/` `9/9` `56/56`, `bundle-budget: passed`).
- **Stage-2 full check (`origin/main@6a83d259e` merged):** ran `pnpm install --frozen-lockfile && env -u CI pnpm check` (including affected Node + `@arcward/worldgen` Chromium/WebGPU browser suites) on the final PR #7030 head, recorded on PR #7030.
