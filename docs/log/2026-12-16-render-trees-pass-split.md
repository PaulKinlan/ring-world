# 2026-12-16 — Split `trees/pass.ts` into cohesive submodules (#6984, Refs #5374)

## Summary

Modularized `packages/render/src/trees/pass.ts` from `2,781` LOC down to `543` LOC and graduated `"packages/render/src/trees/pass.ts": 2781` from `tools/check/src/ratchets/god-files-allowlist.json` (`-2,781` allowlisted god-file LOC).

## Module Layout (Strictly Acyclic DAG)

- `packages/render/src/trees/pass.ts` (`543` LOC): `TreePass` public facade, constructor/getters/setters, lifecycle (`init`, `setRing`, `resetHistory`, `destroy`), `preparePrepass`, `prepassOpaque`, `prepass`, `encode` (`2` `performance.now()` calls inside `encode()`, strictly `<= 3` allowlist; standalone `beginRenderPass` paired directly with `applySharedColorViewport`), re-exports, and `export default factory`.
- `packages/render/src/trees/pass-shaders.ts` (`451` LOC): WGSL anchor hooks, `TREE_MESH_PREPASS_WGSL`, `TREE_IMP_PREPASS_WGSL`, `TREE_AMBIENT_BIND_GROUP`, `buildTreeMeshShaderWgsl`, `buildTreeImpostorShaderWgsl`, `buildTreeCullShaderWgsl`, and prebuilt WGSL constants (`TREE_CULL_SHADER_*`, `TREE_MESH_SHADER_*`, `TREE_IMPOSTOR_SHADER_*`).
- `packages/render/src/trees/pass-shared.ts` (`342` LOC): shared WebGPU stage/buffer flag constants, cull/indirect/bucket/wind constants, `TreePassOptions`, `TreePassStats`, `TreeGpuHandles`, `createTreeGpuHandles`, packed pool allocation/retirement helpers, residency config resolution, flora grammar sync, and memory reporting.
- `packages/render/src/trees/pass-pipelines.ts` (`541` LOC): `initTreeGpuResources` allocating buffers, samplers, bind group layouts, `ShadowResources`/`AmbientResources`, `ImpostorAtlas`, `TreeShadowCaster`, and compiling the 9 draw and 4 cull pipelines with `shader-f16` fallback and literal `entryPoint`/`constants` descriptors.
- `packages/render/src/trees/pass-draws.ts` (`418` LOC): reusable pass descriptors (`createTreeRenderPassDescriptors`, `clearTreeRenderPassViews`), `ensureTreeBindGroups`, `recordTreeDraws`, and `destroyTreeGpuResources`.
- `packages/render/src/trees/pass-cull.ts` (`511` LOC): preallocated cull/variant/bucket/param staging buffers, `syncTreeVariantBuffers`, `writeTreeParamsBuffer`, `packVisibleTreeTilesAndChunks`, `dispatchTreeCullPass`, `packAndUploadTreeTile`, and `fillTreeShadowSources` (`0` `performance.now()` calls).
- `packages/render/src/trees/pass-frame.ts` (`518` LOC): `TreePass` runtime state container, O'Neill window filter sync, `runTreePrepareCull`, `runTreePrepassStage`, `syncTreeForShadowStage`, and `resetTreeRuntimeState` (`0` `performance.now()` calls).
- `packages/render/src/trees/pass-split.test.ts` (`137` LOC): unit invariants locking `<= 600` LOC across `pass.ts` and `pass-*.ts`, `0` `performance.now()` in helper submodules, strictly acyclic import DAG, public export parity, and bit-for-bit WGSL composition parity.

## Checks

### Stage-1 (offline / `--browser=none`, `origin/main@e072c9372`, `de4971cac`)

- `pnpm exec biome check --write` on `packages/render/src/trees/pass*.ts` and `tools/check/src/ratchets/god-files-allowlist.json`: passed (`10` files, `0` fixes needed)
- `wc -l`: `pass.ts` `543`, `pass-pipelines.ts` `541`, `pass-frame.ts` `518`, `pass-cull.ts` `511`, `pass-shaders.ts` `451`, `pass-draws.ts` `418`, `pass-shared.ts` `342`, `pass-split.test.ts` `137`
- `pnpm --filter @arcward/render exec tsc --noEmit`: passed
- `pnpm --filter @arcward/render exec vitest run --project node src/trees/ src/shadows/ src/device/pipeline-constants.test.ts src/frame/passes-lazy.test.ts`: passed (`23` files, `195` tests)
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none && node tools/check/src/cli.ts`: `pnpm check passed on de4971cac in 7 s` (`repo checks` `24/24`, `typecheck` + `lint` + `build` + `bundle-budget`, `@arcward/web:test:node` `486/486` files / `2,947/2,947` tests)

### Stage-2 (Chromium / GPU, merged `origin/main@7accd0b96`, `8078eee47`)

- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check`: `pnpm check passed on 8078eee47 in 91 s` (`repo checks` `24/24` in `6.4 s`, `bundle-budget: passed`, full `@arcward/render:test:browser` `181 passed | 1 skipped (182)` files / `566 passed | 1 skipped (567)` tests in `48.76s`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser`: `17/17` passed in `30.68s` across all `7/7` `apple · metal-3` visual reference views (`ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.82%`, `ref-into-the-ground` `0.06%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.21%`)
