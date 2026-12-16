# Log: Modularize `packages/render/src/sky/pass.ts` (#6980)

- **Issue:** #6980 (Refs #5374)
- **Date:** 2026-12-16
- **Branch:** `antigravity/render-sky-pass-split-6980`

## Changes

Split `packages/render/src/sky/pass.ts` (`1,168` LOC, `0` inline WGSL) into five strictly acyclic submodules (`<= 600` LOC each) and graduated `packages/render/src/sky/pass.ts` out of `tools/check/src/ratchets/god-files-allowlist.json` (`-1,168` allowlist cap LOC):

- `packages/render/src/sky/pass.ts` (`382` LOC): `SkyPass` facade preserving every named export (`11` values + `2` types + `default`), `SkyPass` public surface, `performance.now()` (`init` + single `boot.sky_first_frame_ms` emission inside `encode()`), and standalone `beginRenderPass()` paired directly with `applySharedColorViewport()`.
- `packages/render/src/sky/pass-shared.ts` (`151` LOC): constants (`flag`, `supersededBy`, `SKY_PASS_ORDER`, `SKY_HDR_CAP`, GPU usage/stage flags, uniform sizes), WGSL composition (`buildSkyShaderWgsl`, `SKY_SHADER_WGSL`, `SKY_SHADER_F16_WGSL`), CPU math helpers, `SkyLightKindIndex`, `skyLightKindForRing`, and `SkyPassOptions`.
- `packages/render/src/sky/pass-pipelines.ts` (`313` LOC): WebGPU bind-group layout, specialized pipeline lookup (`getSpecializedSkyPipeline`), async background prewarm (`prewarmSecondarySkyPipeline`), `shader-f16` fallback (`initSkyPipelineResources`), and teardown (`destroySkyPipelineResources`).
- `packages/render/src/sky/pass-overview.ts` (`216` LOC): overview albedo/heights texture allocation, mip pyramid upload (`uploadSkyOverviewData`), 1x1 partial texel patching (`patchSkyOverview`), and 2-frame deferred texture retirement (`flushRetiredSkyTextures`, `destroySkyOverviewResources`).
- `packages/render/src/sky/pass-uniforms.ts` (`371` LOC): zero-allocation CPU camera, scheme lighting, cylinder-source light, and atmosphere precomputation with dirty buffer deduplication (`createSkyUniformState`, `packAndUploadSkyUniforms`, `resetSkyUniformState`).
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"packages/render/src/sky/pass.ts": 1168`.

## Verification

- `pnpm exec biome check --write` passed.
- `node tools/check/src/cli.ts` passed (`24/24` repo checks).
- `pnpm --filter @arcward/render exec tsc --noEmit` passed.
- `pnpm --filter @arcward/render exec vitest run --project node src/sky/ src/shadow-squares/ src/device/pipeline-constants.test.ts src/frame/passes-lazy.test.ts` passed (`16` test files, `117` tests).
- Stage-1 off-GPU workspace gate (`pnpm check --strict --browser=none`) passed on `c6b990b02` in `45 s` (`24/24` repo checks, `bundle-budget: passed`, `@arcward/render:test:node` `337` files, `@arcward/tool-check:test:node` `33` files, `@arcward/web:test:node` `485` files).
- Stage-2 full `pnpm check` (Chromium WebGPU) and `@arcward/tool-bench test:browser` (`17/17` metal-3 visual refs) verification recorded in the exact-head `PR #6981` check comment after merging `origin/main@bb8d33162`.
