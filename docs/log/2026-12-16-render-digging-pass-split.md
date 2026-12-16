# Log: Modularize `packages/render/src/digging/pass.ts` (#6957)

- **Issue:** #6957 (Refs #5374)
- **Date:** 2026-12-16
- **Branch:** `antigravity/render-digging-pass-split-6957`

## Changes

Split `packages/render/src/digging/pass.ts` (`1,431` LOC) into four strictly acyclic submodules (`<= 600` LOC each) and graduated `packages/render/src/digging/pass.ts` out of `tools/check/src/ratchets/god-files-allowlist.json` (`-1,431` allowlist cap LOC):

- `packages/render/src/digging/pass.ts` (`415` LOC): `DiggingPass` class facade, `createDiggingPass`, default factory, all re-exports preserving the public API, standalone `beginRenderPass` paired directly with `applySharedColorViewport`, coalesced `sharedColorPass` path, `collectActiveCutouts`, `prepass`, `encode`, `destroy`.
- `packages/render/src/digging/pass-shared.ts` (`251` LOC): constants (`DIGGING_PASS_ORDER`, `DIGGING_HDR_CAP`, `DEFAULT_CHUNK_SPAN_M`, instance/buffer layout constants), public option/stat interfaces (`DiggingPassOptions`, `DiggingPassStats`), internal state entry types, WGSL builder exports (`buildDiggingShaderWgsl`, `DIGGING_SHADER_WGSL`, `DIGGING_SHADER_F16_WGSL`), palette packing, spec-key encoders, origin/distance helpers, `safeDestroy`.
- `packages/render/src/digging/pass-pipelines.ts` (`539` LOC): `DiggingGpuState`, `createDiggingGpuState`, `releaseDiggingGpuState`, `waitForDiggingPendingPipelines`, `initDiggingGpuResources`, `ensureDiggingBindGroup`, prepass & lit pipeline specialization/selection (`selectDiggingPrepassPipeline`, `selectDiggingLitPipeline`), and draw recording (`recordDiggingDraws`).
- `packages/render/src/digging/pass-prepare.ts` (`479` LOC): chunk queue lifecycle (`createDiggingQueueState`, `clearDiggingQueueChunks`, `enqueueDiggingMesh`, `enqueueDiggingDensity`, `removeDiggingChunk`), bounded nearest-first CPU/WASM remesh upload draining, frustum culling, O'Neill wrap-aware cutouts/sorting, and dirty instance upload (`prepareDiggingFrame`).
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"packages/render/src/digging/pass.ts": 1431`.

## Verification

- `pnpm exec biome check --write` passed.
- `node tools/check/src/cli.ts` passed (all repo checks green).
- `pnpm --filter @arcward/render exec tsc --noEmit` passed.
- `pnpm --filter @arcward/render exec vitest run --project node src/digging/ src/device/pipeline-constants.test.ts` passed (`4` test files, `37` tests).
- Stage-1 full workspace gate (`pnpm check --strict --browser=none`) and Stage-2 Chromium + `tool-bench` visual verification recorded on the PR.
