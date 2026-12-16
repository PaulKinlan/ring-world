# Task log: `#7045` — Modularize `packages/render/src/post/tonemap.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7045` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-post-tonemap-split-7045` (merged `origin/main@a2911ba72`)

## Summary

Split the monolithic `packages/render/src/post/tonemap.ts` (921 LOC) into a strictly acyclic three-module layout with zero `performance.now()` calls, zero post-warmup allocations, and bit-for-bit identical WGSL shader outputs, graduating the entry from `tools/check/src/ratchets/god-files-allowlist.json` (`-921` cap LOC).

## Module breakdown & LOC

| File | Role | LOC |
| --- | --- | --- |
| `packages/render/src/post/tonemap-presets.ts` | Baseline dial constants, grade preset definitions, WGSL f32/f16 shader composition, bounded scalar/RGB helpers | 223 |
| `packages/render/src/post/tonemap-cpu.ts` | Grade preset application, star white balance, CPU ACES fit, `demoPostReference`, `evaluateTonemapCpu`, and zero-alloc `packTonemapParams` | 350 |
| `packages/render/src/post/tonemap.ts` | `PostToneMapStage` render pass facade, `TonemapEncodeOptions`, pipeline specialization cache, and public re-exports | 440 |
| `packages/render/src/post/tonemap-split.test.ts` | Node parity & invariant locks (<= 600 LOC, 0 `performance.now()`, acyclic DAG, export/method parity, WGSL SHA-256 locks) | 104 |

## Invariants preserved

- **WGSL SHA-256 parity:**
  - `POST_TONEMAP_WGSL`: `de0cc750101f239c331045da471df311c7e5e6ef2ebf9793321f12b9661f70b1`
  - `POST_TONEMAP_F16_WGSL`: `76f4622069dcde20b0e4ac1491d775312adf6ab1dbd3e038768492a74188ebe1`
- **Public API parity:** All exports (`PostToneMapStage`, `TonemapEncodeOptions`, `PostArtDials`, `GradePreset`, `GradePresetId`, `PackTonemapInputs`, constants, presets, WGSL builders/sources, CPU reference evaluators) preserved unchanged from `packages/render/src/post/tonemap.ts`.
- **Render pass discipline:** Standalone `beginRenderPass` paired directly with `applySharedColorViewport`, literal `entryPoint`/`constants` descriptors, and zero-alloc `encode()` preserved cleanly.

## Verification

### Stage-1 (no Chromium)

- `pnpm exec biome check --write packages/render/src/post/tonemap*.ts tools/check/src/ratchets/god-files-allowlist.json` — passed
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed
- `pnpm --filter @arcward/render exec vitest run --project node src/post/ src/device/pipeline-constants.test.ts` — 9 files, 86 tests passed (`3.82s`)
- `env -u CI pnpm check --strict --browser=none` — `pnpm check passed on 15b995ef3 in 65 s` (`0` Chromium)

### Stage-2 (with `[chromium-slot GRANTED]`, `origin/main@a2911ba72`)

- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check` on code/test head `c3017cd0b` — `pnpm check passed on c3017cd0b in 102 s`:
  - `repo checks`: passed in `4.8 s`
  - `@arcward/render:test:browser`: `181 passed | 1 skipped (182)`, `566 passed | 1 skipped (567)` in `51.2 s` (`apple · metal-3`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` on `c3017cd0b` — `17 passed (17)` in `31.16s` (`7/7` `apple · metal-3` visual refs):
  - `ref-first-light`: `0.02%` changed (`14/57600` px, mean Δ=`0.18`, `96ms+2139ms`, `apple · metal-3`)
  - `ref-from-the-ridge`: `1.24%` changed (`717/57600` px, mean Δ=`0.67`, `144ms+2094ms`, `apple · metal-3`)
  - `ref-high-day`: `0.83%` changed (`478/57600` px, mean Δ=`3.43`, `185ms+12457ms`, `apple · metal-3`)
  - `ref-into-the-ground`: `0.07%` changed (`42/57600` px, mean Δ=`3.51`, `181ms+2114ms`, `apple · metal-3`)
  - `ref-into-the-star`: `0.17%` changed (`100/57600` px, mean Δ=`0.26`, `145ms+2118ms`, `apple · metal-3`)
  - `ref-long-dusk`: `0.04%` changed (`23/57600` px, mean Δ=`0.18`, `154ms+2108ms`, `apple · metal-3`)
  - `ref-under-the-plate`: `0.20%` changed (`117/57600` px, mean Δ=`0.87`, `214ms+3134ms`, `apple · metal-3`)
- Final exact-head `pnpm check` run after committing this log update (code/test tree identical to `c3017cd0b`).
