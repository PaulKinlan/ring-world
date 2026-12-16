# Task log: `#7045` — Modularize `packages/render/src/post/tonemap.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7045` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-post-tonemap-split-7045`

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
- `env -u CI pnpm check --strict --browser=none` — verified on committed Stage-1 PR head (`0` Chromium)

### Stage-2 (pending `[chromium-slot]`)

- Targeted/full Chromium WebGPU browser tests and `@arcward/tool-bench test:browser` (`17/17` refs) — pending `[chromium-slot GRANTED]`
