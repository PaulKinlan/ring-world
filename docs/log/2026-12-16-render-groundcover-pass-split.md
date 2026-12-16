# 2026-12-16 — Split `groundcover/pass.ts` into cohesive submodules (#6988, Refs #5374)

## Summary

Modularized `packages/render/src/groundcover/pass.ts` from `2,278` LOC down to `499` LOC and graduated `"packages/render/src/groundcover/pass.ts": 2278` from `tools/check/src/ratchets/god-files-allowlist.json` (`-2,278` allowlisted god-file LOC).

## Module Layout (Strictly Acyclic DAG)

- `packages/render/src/groundcover/pass.ts` (`499` LOC): `GroundCoverPass` public facade, constructor/getters/setters, lifecycle (`init`, `setRing`, `resetHistory`, `destroy`), `preparePrepass`, `prepass`, `encode` (`3` `performance.now()` calls inside `encode()`, matching `LEGACY_ENCODE_PERF_NOW_ALLOWLIST` cap `3`; standalone `beginRenderPass` paired directly with `applySharedColorViewport`), re-exports, and `export default factory`.
- `packages/render/src/groundcover/pass-shaders.ts` (`537` LOC): WGSL anchor hooks, `GC_PREPASS_WGSL`, `buildGroundCoverShaderWgsl`, `buildGroundCoverPrepassShaderWgsl`, and prebuilt WGSL constants (`GROUNDCOVER_SHADER_*`, `GROUNDCOVER_PREPASS_SHADER_*`).
- `packages/render/src/groundcover/pass-shared.ts` (`167` LOC): shared WebGPU stage/buffer flag constants, uniform offset constants, `GroundCoverPassOptions`, `GroundCoverPassStats`, `GroundCoverGpuHandles`, and `createGroundCoverGpuHandles`.
- `packages/render/src/groundcover/pass-pipelines.ts` (`461` LOC): `initGroundCoverGpuResources` and `readGroundCoverIndirectInstanceCount` (literal `entryPoint` descriptors preserved on compute/render pipelines and `buildRockPipelines`).
- `packages/render/src/groundcover/pass-draws.ts` (`280` LOC): reusable pass descriptors (`createGroundCoverRenderPassDescriptors`, `clearGroundCoverRenderPassViews`), `ensureGroundCoverBindGroups`, `recordGroundCoverPrepass`, `recordGroundCoverDraws`, and `destroyGroundCoverGpuHandles`.
- `packages/render/src/groundcover/pass-cull.ts` (`570` LOC): preallocated uniform/reset scratch state (`createGroundCoverRuntimeState`), static species/material packing, sim-tick speed estimation, and `dispatchGroundCoverScatter` (`0` `performance.now()` calls).
- `packages/render/src/groundcover/pass-split.test.ts` (`134` LOC): unit invariants locking `<= 600` LOC across `pass.ts` and `pass-*.ts`, `0` `performance.now()` in helper submodules, strictly acyclic import DAG, public export parity, and bit-for-bit WGSL composition parity.

## Checks

### Stage-1 (offline / `--browser=none`, `origin/main@89cb37b3a`, `5a3647fe6`)

- `pnpm exec biome check` on `packages/render/src/groundcover/pass*.ts` and `tools/check/src/ratchets/god-files-allowlist.json`: passed (`10` files, `0` warnings/errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/groundcover/ src/shadows/producers.test.ts src/device/subgroups.test.ts src/device/pipeline-constants.test.ts src/trees/lifecycle.test.ts`: passed (`12` files, `92` tests)
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none && node tools/check/src/cli.ts`: `pnpm check passed on 5a3647fe6 in 48 s` (`repo checks` `24/24`, `typecheck` + `lint` + `build` + `bundle-budget`, `@arcward/tool-check` `33/33`, `@arcward/render:test:node` `339/339`, `@arcward/web:test:node` `487/487`)

### Stage-2 (Chromium / GPU, merged `origin/main@f7eb5fb81`, `58ac3c788`)

- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check`: `pnpm check passed on 58ac3c788 in 89 s` (`repo checks` `24/24` in `5.1 s`, `bundle-budget: passed`, full `@arcward/render:test:browser` `181 passed | 1 skipped (182)` files / `566 passed | 1 skipped (567)` tests in `50.8 s`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser`: `17/17` passed in `31.86s` across all `7/7` `apple · metal-3` visual reference views (`ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.69%`, `ref-into-the-ground` `0.06%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.06%`)
