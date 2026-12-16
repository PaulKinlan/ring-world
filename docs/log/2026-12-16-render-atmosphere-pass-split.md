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
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none && node tools/check/src/cli.ts`: run on committed HEAD

### Stage-2 (Chromium / GPU, pending `[chromium-slot]` grant)

- Pending `[chromium-slot]` grant for exact-head `pnpm install --frozen-lockfile && pnpm check` and `@arcward/tool-bench` `test:browser` (`17/17`).
