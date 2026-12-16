# Log: Modularize `packages/render/src/ambient/pass.ts` (#6972)

- **Issue:** #6972 (Refs #5374)
- **Date:** 2026-12-16
- **Branch:** `antigravity/render-ambient-pass-split-6972`

## Changes

Split `packages/render/src/ambient/pass.ts` (`1,381` LOC, `0` inline WGSL) into four strictly acyclic submodules (`<= 600` LOC each) and graduated `packages/render/src/ambient/pass.ts` out of `tools/check/src/ratchets/god-files-allowlist.json` (`-1,381` allowlist cap LOC):

- `packages/render/src/ambient/pass.ts` (`553` LOC): `AmbientPass` class facade preserving every re-export (`renderTargetExtent`, `gtao.ts`, `gtao-shader.ts`, `horizon.ts`, `resources.ts`), all direct exports, default factory, every `AmbientPass` public member, `encode()` (`<= 5` `performance.now()` calls preserved; standalone `beginRenderPass` paired directly with `applySharedColorViewport`), and `destroy()`.
- `packages/render/src/ambient/pass-shared.ts` (`245` LOC): constants (`PASS_ORDER_AMBIENT`, `AMBIENT_TARGET_FORMAT`, `AMBIENT_HERO_GPU_BUDGET_MS`, `flag`, GPU usage/stage flags), public types (`AmbientExternalInputs`, `AmbientPassOptions`, `AmbientPassStats`), `AmbientPipelineHandles`, safe teardown helpers (`safeDestroy`, `safeRelease`, `align256`, `firstValidDim`), and deduplicated GTAO uniform packing (`writeAmbientUniforms`).
- `packages/render/src/ambient/pass-pipelines.ts` (`327` LOC): compute/pack/blit/direct-`r8unorm` pipeline compilation (`f16 -> f32` fallback), uniform buffers, and `AmbientResources` lifecycle (`createAmbientPipelineHandles`, `initAmbientPipelineResources`, `destroyAmbientPipelineResources`).
- `packages/render/src/ambient/pass-targets.ts` (`487` LOC): half-resolution GTAO/history target allocation, 2-slot deferred GPU retirement (`flushRetiredAmbient`, `flushAllRetiredAmbient`, `releaseAmbientTargets`), VRAM accounting, and cached compute/pack/blit/direct bind-group construction (`ensureAmbientTargets`, `ensureAmbientBindGroups`, `invalidateAmbientBindGroups`).
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"packages/render/src/ambient/pass.ts": 1381`.

## Verification

- `pnpm exec biome check --write` passed.
- `node tools/check/src/cli.ts` passed (`24/24` repo checks).
- `pnpm --filter @arcward/render exec tsc --noEmit` passed.
- `pnpm --filter @arcward/render exec vitest run --project node src/ambient/ src/device/tier1-formats.test.ts src/device/pipeline-constants.test.ts src/frame/passes-lazy.test.ts` passed (`7` test files, `53` tests).
- Stage-1 off-GPU workspace gate (`pnpm check --strict --browser=none`) and Stage-2 Chromium + `@arcward/tool-bench test:browser` (`17/17` visual refs) recorded on the PR.
