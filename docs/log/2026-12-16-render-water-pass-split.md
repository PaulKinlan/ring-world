# 2026-12-16 — Modularize `packages/render/src/water/pass.ts` (#6932)

Refs #5374 · Closes #6932

## What changed

Split the `2,377`-LOC monolithic `packages/render/src/water/pass.ts` into cohesive submodules (`pass-*.ts`) + slim `pass.ts`, preserving all `15` public exports (`DEFAULT_RAPIDS_TUNING`, `flag`, `MAX_WATER_DRAW_TILES`, `PREPASS_WATER_MAX_DIST_M`, `RapidsTuning`, `WATER_HDR_CAP`, `WATER_SHADER_F16_WGSL`, `WATER_SHADER_WGSL`, `WaterFrameContext`, `WaterPassOptions`, `WaterPassStats`, `waterOneillBandPairCount`, `WaterPass`, `createWaterPass`, default `RenderPassFactory`) and all `31` `WaterPass` public members identically:

- `packages/render/src/water/pass-shared.ts` (`560` LOC): shared constants, GPU bitflag fallbacks, public option/stat/context interfaces, `waterOneillBandPairCount`, reusable batch counters, render pass attachment descriptors, `WaterGpuResources` holder/release, config helpers, and long-lived packing scratch buffers.
- `packages/render/src/water/pass-occlusion.ts` (`159` LOC): `isWaterTileOccludedByTerrain` sightline cone occlusion culling against resident terrain tiles.
- `packages/render/src/water/pass-pipelines.ts` (`569` LOC): lit/prepass/underwater pipeline initialization with `shader-f16` selection and `initGen`/OOM rollback, plus specialized async variant caches (`resolveLitWaterPipeline`, `resolvePrepassWaterPipeline`, `resolveWaterLitPipelinePair`).
- `packages/render/src/water/pass-draw.ts` (`379` LOC): bind-group caching (`ensureWaterMainBindGroup`, `ensureWaterDepthBindGroup`, `ensureWaterUnderwaterBindGroup`), O'Neill glass-bay aware `computeWaterSubmersionDepth`, `encodeWaterMotionReactive`, `encodeWaterPrepass`, and `drawWaterLitBatches`.
- `packages/render/src/water/pass-prepare.ts` (`581` LOC): frustum wedge culling, terrain occlusion integration, LOD tier classification, dirty-checked uniform upload, and instance slice packing (`prepareWaterFrame`, `refreshWaterBindings`).
- `packages/render/src/water/pass.ts` (`593` LOC): `WaterPass` facade, `RenderPass` lifecycle, standalone `beginRenderPass` paired directly with `applySharedColorViewport`, and public re-exports.
- Graduated `packages/render/src/water/pass.ts` (`-2,377` cap LOC) cleanly out of `tools/check/src/ratchets/god-files-allowlist.json`.

## Stage-1 Checks (off-GPU)

- `wc -l packages/render/src/water/pass*.ts`: all split source files strictly `<= 600` LOC (`pass.ts` `593`, `pass-prepare.ts` `581`, `pass-pipelines.ts` `569`, `pass-shared.ts` `560`, `pass-draw.ts` `379`, `pass-occlusion.ts` `159`).
- `pnpm exec biome check`: `0` errors, `0` warnings.
- `pnpm --filter @arcward/render typecheck`: passed.
- `pnpm --filter @arcward/render exec vitest run --project node src/water/`: `5/5` files (`49/49` tests) passed (`pass.test.ts` `23/23`, `prepass.test.ts` `4/4`, `math.test.ts` `12/12`, `tiles.test.ts` `5/5`, `wasm.test.ts` `5/5`).
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none && node tools/check/src/cli.ts`: `24/24` repo checks (including `dead-code`, `layers`, `imports`, `pr-quality-guards`, `ratchets`) and `bundle-budget` (`frame1DefaultPassesGz`).
