# 2026-12-16 — Modularize `packages/render/src/models/pass.ts` (#6918)

Refs #5374 · Closes #6918

## What changed

Split the `2,084`-LOC monolithic `packages/render/src/models/pass.ts` into cohesive submodules (`pass-*.ts`) + slim `pass.ts`, preserving all `16` public exports (`flag`, `MODELS_PASS_ORDER`, `MAX_MODELS`, `MAX_MODEL_INSTANCES`, `MODEL_ONEILL_SEAM_MARGIN`, `modelOneillBandPairCount`, `isModelPlacementInOneillWindow`, `ModelSource`, `ModelPassOptions`, `ModelManifestOptions`, `ModelPassStats`, `interleaveModelVertices`, `computeModelShadowCascadeMask`, `ModelPass`, `createModelPass`, default `RenderPassFactory`) and all `25` public `ModelPass` members identically:

- `packages/render/src/models/pass-shared.ts` (`271` LOC): shared constants, GPU bitflag fallbacks, public option/stat interfaces, O'Neill band/window placement helpers, bucket layout constants, reusable pass attachment descriptors, and `resolveLodRange` / `orderedLayouts`.
- `packages/render/src/models/pass-mesh.ts` (`276` LOC): `interleaveModelVertices`, `ModelStore` manifest store lifecycle, CPU-side radius cache resolution, GPU mesh upload/lookup, and shadow-mesh residency checks.
- `packages/render/src/models/pass-pipelines.ts` (`562` LOC): base + shadow pipeline compilation with `shader-f16` fallback, OOM/initGen cancellation rollback, async specialized pipeline compilation cache, and material uniform upload.
- `packages/render/src/models/pass-cull.ts` (`536` LOC): frustum basis setup, WASM + TypeScript cull/pack orchestration, 2-frame deferred instance-buffer retirement ring, role tagging, and macro-only distant bucket detection.
- `packages/render/src/models/pass-draw.ts` (`418` LOC): `computeModelShadowCascadeMask`, screen/prepass/macro-lit indexed draw submission, and shadow-cascade draw encoding without per-frame allocations.
- `packages/render/src/models/pass.ts` (`574` LOC): `ModelPass` facade, `FrameHookPass` / `ShadowCaster` wiring, standalone `beginRenderPass` + paired `applySharedColorViewport` call sites, and public re-exports.
- Graduated `packages/render/src/models/pass.ts` (`-2,084` cap LOC) cleanly out of `tools/check/src/ratchets/god-files-allowlist.json`.

## Stage-1 Checks (off-GPU)

- `wc -l packages/render/src/models/pass*.ts`: all split source files `<= 600` LOC (`pass.ts` `574`, `pass-pipelines.ts` `562`, `pass-cull.ts` `536`, `pass-draw.ts` `418`, `pass-mesh.ts` `276`, `pass-shared.ts` `271`).
- `pnpm exec biome check`: `0` errors, `0` warnings.
- `pnpm --filter @arcward/render typecheck`: passed.
- `pnpm --filter @arcward/render exec vitest run --project node src/models/`: `11/11` files (`96/96` tests) passed (`pass.test.ts` `15/15`, `wasm.test.ts` `5/5`, `glb-decoder.test.ts` `7/7`, `glb-wasm.test.ts` `6/6`, `mesh-ops.test.ts` `7/7`, `store.test.ts` `6/6`, `lod.test.ts` `12/12`, `material.test.ts` `24/24`, `model.wgsl.test.ts` `9/9`, `glb.test.ts` `4/4`, `cull-pack-ts.test.ts` `1/1`).
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none && node tools/check/src/cli.ts`: passed (`24/24` repo checks including `dead-code`, `layers`, `imports`, `pr-quality-guards`, `ratchets`).
