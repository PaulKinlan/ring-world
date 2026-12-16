# Session log: modularize `packages/worldgen/src/volume/field.ts` (#7035)

- **Date:** 2026-12-16
- **Issue:** #7035 (Refs #5374)
- **Branch:** `antigravity/split-volume-field-7035`

## Summary

Split `packages/worldgen/src/volume/field.ts` (`1,142 -> 4` LOC) into cohesive, strictly acyclic `<= 600` LOC submodules and graduated `packages/worldgen/src/volume/field.ts` (`-1,142` cap LOC) from `tools/check/src/ratchets/god-files-allowlist.json`:

- `field-scratch.ts` (`185` LOC): reusable zero-allocation typed-array scratch buffers, bounded `32`-entry `WeakMap<RingContext, PaddedCacheBucket>` LRU column cache (`acquirePaddedColumns`), and apron height evaluator (`evalApronHeight`).
- `field-sample.ts` (`511` LOC): continuous point density/material evaluators (`baseDensityAt`, `sampleDensityAt`, `sampleVolumeInto`) with deduplicated `normaliseTileS` coordinate normalization.
- `field-padded.ts` (`499` LOC): dense padded voxel block extractor (`fillPaddedChunk`) preserving both WASM `fillPaddedVoxels` fast path and pure-TS fallback.
- `field.ts` (`4` LOC): public facade preserving 100% of value exports (`baseDensityAt`, `sampleDensityAt`, `sampleVolumeInto`, `fillPaddedChunk`).
- `field-dag.test.ts` (`61` LOC): locks exact export surface, `<= 600` LOC ceiling across all `field*.ts` files, and strictly acyclic import DAG.
- `apps/web/dev/rolldown-chunks.ts` (`+1/-1` line `215`): updated `MAIN_WORLD_BOOT_WORLDGEN_GROUP` matcher (`field` -> `field(?:-[^\\/]+)?`) so `volume/field-*.ts` submodules stay grouped in `world-worldgen` instead of falling into `worldgen-shared` (`dev/worklet-dist.test.ts` guard).

## Checks & Budgets

- Targeted `packages/worldgen/src/volume/`: `6 passed (6)` files, `39 passed (39)` tests (`1.60s`), including `fill34x8: ts=12.16 ms -> wasm=0.55 ms (21.98x)`, `fillPaddedChunk(18^3)=0.036 ms norm warm / 1.000 ms cold-apron` (budget `1.5 ms`), `untouchedSample=0.82 us`, and `field-dag.test.ts` `2/2` (`3ms`).
- Targeted `@arcward/web`: `vite.config.test.ts`, `dev/worklet-dist.test.ts` (`jsAssets=674`, `bootFeaturesGz=51,425`, `0` `worldgen-shared` leakage), and `dev/shared-workers.test.ts` (`3/3` files, `17/17` tests in `3.70s`) + `@arcward/web build` (`2.04s`).
- `pnpm --filter @arcward/worldgen typecheck`, `pnpm exec biome check`, and `node tools/check/src/cli.ts` (`24/24` repo checks + `bundle-budget`, `0` dead-code issues, `-1,142` god-files cap LOC): passed.
- **Stage-1 off-GPU check (`2304f9cf8`):** `env -u CI pnpm check --strict --browser=none` passed in `109 s` (`repo checks` `24/24`, `Tasks: 20/20` in `105.0 s`, `@arcward/worldgen:test:node` `185 passed | 1 skipped (186)` / `1074 passed | 1 skipped (1075)`, `@arcward/web:test:node` `494/494`, `bundle-budget: passed`).
- **Stage-2 full check (`origin/main@19ef27b8a` merged):** ran `pnpm install --frozen-lockfile && env -u CI pnpm check` (affected Node + `@arcward/worldgen` + `@arcward/web` Chromium/WebGPU browser suites) on the final PR #7037 head, recorded on PR #7037.
