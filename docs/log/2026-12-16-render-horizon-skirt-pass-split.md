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

### Stage-1 (offline / `--browser=none`, merged `origin/main@965effadc`)

- `pnpm exec biome check` on `packages/render/src/horizon-skirt/pass*.ts` and `tools/check/src/ratchets/god-files-allowlist.json`: passed
- `pnpm --filter @arcward/render exec vitest run --project node src/horizon-skirt/ src/device/pipeline-constants.test.ts src/frame/boot-stages.test.ts src/prepass/pass.test.ts src/sky/lifecycle.test.ts src/sky/overview-patch.test.ts src/terrain/rim-edge.test.ts`: passed
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none && node tools/check/src/cli.ts`: run on committed HEAD

### Stage-2 (Chromium / GPU, pending `[chromium-slot]` grant)

- Pending `[chromium-slot]` grant for exact-head `pnpm install --frozen-lockfile && pnpm check` and `@arcward/tool-bench` `test:browser` (`17/17`).
