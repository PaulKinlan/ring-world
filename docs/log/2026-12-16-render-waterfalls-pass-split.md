# Log: Modularize `packages/render/src/waterfalls/pass.ts` (#6968)

- **Issue:** #6968 (Refs #5374)
- **Date:** 2026-12-16
- **Branch:** `antigravity/render-waterfalls-pass-split-6968`

## Changes

Split `packages/render/src/waterfalls/pass.ts` (`1,421` LOC, `0` inline WGSL) into four strictly acyclic submodules (`<= 600` LOC each) and graduated `packages/render/src/waterfalls/pass.ts` out of `tools/check/src/ratchets/god-files-allowlist.json` (`-1,421` allowlist cap LOC):

- `packages/render/src/waterfalls/pass.ts` (`583` LOC): `WaterfallsPass` facade preserving every named export (`14` + `default`) and public member, feature registration & O'Neill Option B exclusion, coalesced `sharedColorPass` or standalone `beginRenderPass` paired directly with `applySharedColorViewport`, `destroy`, `createWaterfallsPass`, and default factory.
- `packages/render/src/waterfalls/pass-shared.ts` (`190` LOC): constants (`flag`, `WATERFALLS_PASS_ORDER`, `WATERFALLS_HDR_CAP`, `MAX_RIBBON_INSTANCES`, GPU bit/layout constants), WGSL composition (`WATERFALLS_SHADER_WGSL`, `buildWaterfallsShaderWgsl`, `WATERFALLS_SHADER_F16_WGSL`), O'Neill Option B window helpers (`waterfallsOneillBandPairCount`, `isWaterfallOnOneillWindow`), public option/stat interfaces (`WaterfallsPassOptions`, `WaterfallsPassStats`), and `buildBillboardOctagonMesh`.
- `packages/render/src/waterfalls/pass-pipelines.ts` (`534` LOC): WebGPU resource initialization (`initWaterfallsGpuResources`), mesh buffer upload helper (`uploadMeshPair`), unified spec/ro-depth pipeline triplet specialization (`warmWaterfallsTriplet`), bind-group cache (`ensureWaterfallsBindGroup`), pass draw calls (`drawWaterfallsIntoPass`), and teardown (`destroyWaterfallsGpuResources`).
- `packages/render/src/waterfalls/pass-frame.ts` (`249` LOC): preallocated zero-allocation frame scratch (`createWaterfallsFrameScratch`), visible ribbon packing (`packVisibleWaterfallRibbons`), sun-visibility query (`anyDrawnWaterfallSunLit`), and uniform upload (`writeWaterfallUniformParams`).
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"packages/render/src/waterfalls/pass.ts": 1421`.

## Verification

- `pnpm exec biome check --write` passed.
- `node tools/check/src/cli.ts` passed (`24/24` repo checks).
- `pnpm --filter @arcward/render exec tsc --noEmit` passed.
- `pnpm --filter @arcward/render exec vitest run --project node src/waterfalls/ src/device/pipeline-constants.test.ts src/frame/passes-lazy.test.ts` passed (`9` test files, `61` tests).
- Stage-1 off-GPU workspace gate (`pnpm check --strict --browser=none`) and Stage-2 Chromium + `@arcward/tool-bench test:browser` (`17/17` visual refs) recorded on the PR.
