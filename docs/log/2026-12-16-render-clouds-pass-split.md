# 2026-12-16 — Split `clouds/pass.ts` into cohesive submodules (#6991, Refs #5374)

## Summary

Modularized `packages/render/src/clouds/pass.ts` from `3,445` LOC down to `437` LOC and graduated `"packages/render/src/clouds/pass.ts": 3445` from `tools/check/src/ratchets/god-files-allowlist.json` (`-3,445` allowlisted god-file LOC — removing the final remaining `>2,000` LOC file in the repository).

## Module Layout (Strictly Acyclic DAG)

- `packages/render/src/clouds/pass.ts` (`437` LOC): `CloudsPass` public facade, constructor/getters/setters matching all original mutable flags & properties, `setRenderFlags`, `setAtmosphere*`, `init`, `setRing`, `prepareFrameUniforms`, `prepareShadows`, `preparePreComposite`, `encode` (`3` `performance.now()` calls inside `encode()`, strictly `<= 3` allowlist; standalone `beginRenderPass` paired directly with `applySharedColorViewport`), `destroy`, re-exports, `createCloudsPass`, and `export default factory`.
- `packages/render/src/clouds/pass-shared.ts` (`283` LOC): shared WebGPU bitflags, uniform buffer offsets, `CLOUD_HDR_CAP`, `CLOUD_PASS_UNIFORMS_WGSL`, public option/stat/source types, and `createCloudRuntimeState`.
- `packages/render/src/clouds/pass-shader-march-sample.ts` (`204` LOC): raymarch WGSL prelude builder (`buildCloudMarchPreludeWgsl`: f16 aliases, bindings, `hifiCloudNearAerial`, step jitter/unjitter, height/weather/coarse density samplers).
- `packages/render/src/clouds/pass-shader-march.ts` (`494` LOC): quarter-res volumetric raymarch loop (`CLOUD_MARCH_WGSL`, `CLOUD_MARCH_F16_WGSL`) concatenated bit-for-bit with `buildCloudMarchPreludeWgsl`.
- `packages/render/src/clouds/pass-shader-reproject.ts` (`402` LOC): `buildCloudReprojectWgsl` and `CLOUD_REPROJECT_*` WGSL variants (non-subgroup & subgroup, f32 & f16).
- `packages/render/src/clouds/pass-shader-composite.ts` (`229` LOC): bilateral depth-aware upsample & composite WGSL (`CLOUD_COMPOSITE_WGSL`, `CLOUD_COMPOSITE_F16_WGSL`).
- `packages/render/src/clouds/pass-pipelines.ts` (`422` LOC): `initCloudGpuResources` creating layouts, persistent resources, base march/composite pipelines (with `shader-f16` fallback), and 4-tier subgroup/f16 reprojection pipeline (`0` `performance.now()` calls).
- `packages/render/src/clouds/pass-resources.ts` (`388` LOC): quarter-res render target/tile-buffer management, bind-group wiring, atmosphere bind-group resolution, deferred resource retirement, and `destroyCloudGpuResources` (`0` `performance.now()` calls).
- `packages/render/src/clouds/pass-uniforms.ts` (`489` LOC): layer/sun helpers, fallback `prevViewProj`, `prepareCloudFrameUniforms`, `runCloudPrepareShadowStep`, and `packAndUploadCloudUniforms` (`0` `performance.now()` calls).
- `packages/render/src/clouds/pass-draws.ts` (`360` LOC): specialized march/overlay pipeline lookup, `runCloudComputeStep`, and `recordCloudCompositeDraw` (`0` `performance.now()` calls).
- `packages/render/src/clouds/pass-split.test.ts` (`131` LOC): unit invariants locking `<= 600` LOC across `pass.ts` and `pass-*.ts`, `0` `performance.now()` in helper submodules, strictly acyclic import DAG, export/member parity, and exact SHA-256 digests of all 8 WGSL exports.

## Checks

### Stage-1 (offline / `--browser=none`, merged `origin/main@4d1f5d1a3`)

- `pnpm exec biome check` on `packages/render/src/clouds/pass*.ts` and `tools/check/src/ratchets/god-files-allowlist.json`: passed (`13` files, `0` warnings/errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/clouds/ src/device/subgroups.test.ts src/device/pipeline-constants.test.ts src/trees/lifecycle.test.ts`: passed (`10` files, `93` tests)
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none && node tools/check/src/cli.ts`: `pnpm check passed on 8372cb22c in 52 s` (`24/24` repo checks, `@arcward/web:test:node` `488/488` files / `2,951/2,951` tests, `bundle-budget: passed`)

### Stage-2 (Chromium / GPU, merged `origin/main@3d80b2b09`)

- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check` on code/test tree `5104207cd`: `pnpm check passed on 5104207cd in 97 s` (`repo checks: passed in 5.2 s` `24/24`, `@arcward/render:test:browser` `181 passed | 1 skipped (182)` / `566 passed | 1 skipped (567)` in `51.22s`, `bundle-budget: passed`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` on `5104207cd`: `17/17` passed in `31.56s` (`7/7` low-res `apple · metal-3` visual reference comparisons passed: `ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.54%`, `ref-into-the-ground` `0.07%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.17%`)
