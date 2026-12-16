# 2026-12-16 — Split `horizon-skirt/pass.ts` into cohesive submodules (#7000, Refs #5374)

## Summary

Modularized `packages/render/src/horizon-skirt/pass.ts` from `1,129` LOC down to `579` LOC and graduated `"packages/render/src/horizon-skirt/pass.ts": 1129` from `tools/check/src/ratchets/god-files-allowlist.json` (`-1,129` allowlisted god-file LOC).

## Module Layout (Strictly Acyclic DAG)

- `packages/render/src/horizon-skirt/pass.ts` (`579` LOC): `OverviewSkirtPass` lifecycle/prepass/render encoding (`encode()` keeps standalone `beginRenderPass` paired directly with `applySharedColorViewport`, preserves exact teardown resource ordering, and preserves 100% of runtime/type exports).
- `packages/render/src/horizon-skirt/pass-shared.ts` (`182` LOC): WebGPU stage/buffer/texture bitflags, `OverviewSkirtOptions`, `buildOverviewSkirtShaderWgsl`, `OVERVIEW_SKIRT_SHADER_WGSL`, `OVERVIEW_SKIRT_SHADER_F16_WGSL`, `hasHifiSkyPass`, `safeDestroy`, and zero-allocation resident terrain occlusion sampling (`sampleTerrainOcclusionInto`).
- `packages/render/src/horizon-skirt/pass-overview.ts` (`257` LOC): `SkirtOverviewState`, `resetSkirtOverviewForRing`, `patchSkirtOverviewTexels`, `uploadSkirtOverviewBand`, and `destroySkirtOverviewTextures`.
- `packages/render/src/horizon-skirt/pass-spec.ts` (`164` LOC): async specialized render-pipeline compilation cache (`SkirtSpecCache`, `resolveSkirtPrepassPipeline`, `resolveSkirtColorPipeline`, `countPendingSkirtSpecs`, `waitPendingSkirtSpecs`).
- `packages/render/src/horizon-skirt/pass-resources.ts` (`196` LOC): `initSkirtGpuResources` (with OOM cleanup on partial allocation failure), `isValidSkirtFrameContext`, and `packSkirtFrameUniforms`.
- `packages/render/src/horizon-skirt/pass-split.test.ts` (`117` LOC): unit invariants locking `<= 600` LOC across `pass.ts` and every `pass-*.ts` submodule, `0` `performance.now()`, strictly acyclic import DAG, export/method parity, and exact SHA-256 digests of `OVERVIEW_SKIRT_SHADER_WGSL` and `OVERVIEW_SKIRT_SHADER_F16_WGSL`.

## Checks

### Stage-1 (offline / `--browser=none`, `origin/main@965effadc`)

- `pnpm exec biome check` on `packages/render/src/horizon-skirt/pass*.ts` and `tools/check/src/ratchets/god-files-allowlist.json`: passed (`9` files, `0` warnings/errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/horizon-skirt/ src/device/pipeline-constants.test.ts src/frame/boot-stages.test.ts src/prepass/pass.test.ts src/sky/lifecycle.test.ts src/sky/overview-patch.test.ts src/terrain/rim-edge.test.ts`: passed (`9` files, `59` tests)
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none && node tools/check/src/cli.ts`: `pnpm check passed on 0d7518e7f in 49 s` (`repo checks: passed in 3.1 s` `24/24`, `@arcward/web:test:node` `490/490` / `2,955/2,955`, `bundle-budget: passed`)

### Stage-2 (Chromium / GPU, merged `origin/main@772be023c`)

- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check` on code/test tree `6d6867217`: `pnpm check passed on 6d6867217 in 108 s` (`repo checks: passed in 5.4 s` `24/24`, `@arcward/render:test:browser` `181 passed | 1 skipped (182)` / `566 passed | 1 skipped (567)` in `49.16s`, `bundle-budget: passed`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` on `6d6867217`: `17/17` passed in `30.65s` (`7/7` low-res `apple · metal-3` visual reference comparisons passed: `ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `1.01%`, `ref-into-the-ground` `0.07%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.03%`)
