# 2026-12-16 — Split `atmosphere/pass.ts` into cohesive submodules (#7008, Refs #5374)

## Summary

Modularized `packages/render/src/atmosphere/pass.ts` from `1,163` LOC down to `573` LOC (graduating the final remaining `>1,000` LOC runtime file in `packages/render/src/`) and removed `"packages/render/src/atmosphere/pass.ts": 1163` from `tools/check/src/ratchets/god-files-allowlist.json` (`-1,163` allowlisted god-file LOC).

## Module Layout (Strictly Acyclic DAG)

- `packages/render/src/atmosphere/pass.ts` (`573` LOC): `AtmospherePass`, `createAtmospherePass`, default factory, re-export of all public value (`16`) and type (`4`) exports, retaining the `2` `performance.now()` calls inside `encode()` (`LEGACY_ENCODE_PERF_NOW_ALLOWLIST`), the `2` offscreen LUT/blend `beginRenderPass` calls (`LEGACY_MISSING_VIEWPORT_PASSES`), and the screen `beginRenderPass` paired directly with `applySharedColorViewport`.
- `packages/render/src/atmosphere/pass-shared.ts` (`281` LOC): WGSL shaders (`ATMOS_LUT_SHADER_WGSL`, `buildAtmosShaderWgsl`, `ATMOS_SHADER_WGSL`, `ATMOS_SHADER_F16_WGSL`, `SCATTER_BLEND_WGSL`), WebGPU usage/target constants, specialization key helpers (`atmosLightKindForRing`, `shouldClampAtmosLut`, `atmosPipelineKey`, `PRECOMPILED_ATMOS_KEYS`, `selectAtmosPipelineKey`), `wrapAtmosAbsS`, numeric helpers, and zero-allocation `createAtmosPassDescriptors`.
- `packages/render/src/atmosphere/pass-init.ts` (`309` LOC): `initAtmosphereGpuResources` (concurrent shader/pipeline compilation with `shader-f16` fallback, LUT/blend/uniform resource creation, OOM partial-init cleanup, and literal `entryPoint`/`constants` descriptors).
- `packages/render/src/atmosphere/pass-uniforms.ts` (`183` LOC): `computeAtmosWarmthAndLighting`, `packAtmosFrameUniforms`, and `hasValidInitAtmosphere`.
- `packages/render/src/atmosphere/pass-split.test.ts` (`116` LOC): unit invariants locking `<= 600` LOC across `pass.ts` and every `pass-*.ts` submodule, `0` `performance.now()` and `0` `beginRenderPass` in helper submodules, strictly acyclic import DAG, 100% runtime export parity, and exact SHA-256 digests across `ATMOS_LUT_SHADER_WGSL`, `ATMOS_SHADER_WGSL`, and `ATMOS_SHADER_F16_WGSL`.

## Checks

### Stage-1 (offline / `--browser=none`, `origin/main@25f9746b3`)

- `pnpm exec biome check` on `packages/render/src/atmosphere/pass*.ts` and `tools/check/src/ratchets/god-files-allowlist.json`: passed (`8` files, `0` warnings/errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere/ src/atmosphere-hifi/lifecycle.test.ts src/device/pipeline-constants.test.ts`: passed (`6` files, `42` tests)
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none && node tools/check/src/cli.ts`: `pnpm check passed on 849dd08d5 in 51 s` (`repo checks: passed in 4.8 s` `24/24`, `@arcward/web:test:node` `492/492` / `2,959/2,959`, `bundle-budget: passed`)

### Stage-2 (Chromium / GPU, merged `origin/main@81a80b96d`)

- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check` on code/test tree `7efc8bec8`: `pnpm check passed on 7efc8bec8 in 54 s` (`repo checks: passed in 5.5 s` `24/24`, `@arcward/render` targeted browser `9/9` files / `47/47` tests in `4.20s`, `bundle-budget: passed`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` on `7efc8bec8`: `17/17` passed in `32.86s` (`7/7` low-res `apple · metal-3` visual reference comparisons passed: `ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.41%`, `ref-into-the-ground` `0.07%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.24%`)
