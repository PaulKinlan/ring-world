# Modularizing `packages/render/src/reflections/ssr.ts` (`#6909`)

- **Task / Issues:** `#6909` (`Refs #5374`)
- **Date:** 2026-12-16
- **Branch:** `antigravity/render-ssr-split-6909`

## Summary

Split the `2,181`-LOC `packages/render/src/reflections/ssr.ts` god-file into cohesive, circular-free submodules all strictly `<= 600` LOC while preserving every existing named export on `ssr.ts`, and graduated `packages/render/src/reflections/ssr.ts` out of `tools/check/src/ratchets/god-files-allowlist.json` (`-2,181` cap LOC):

- `packages/render/src/reflections/ssr-wgsl.ts` (`210` LOC): `HIZ_WGSL`, `SSR_WGSL`, `buildSsrWgsl`, and re-exports from `ssr-classify-wgsl.ts` & `ssr-resolve-wgsl.ts`.
- `packages/render/src/reflections/ssr-math.ts` (`312` LOC): SSR/Hi-Z constants, configuration/geometry types, and pure CPU helpers (`ssrConfigForQuality`, `computeHiZMips`, `reflectDirection`, `projectCamRel`, `intersectWaterPlaneCamRel`, `intersectWaterCylinderCamRel`, `traceFlatMirrorScreenPoint`, `screenEdgeFade`, `roughnessFade`).
- `packages/render/src/reflections/ssr-pipelines.ts` (`582` LOC): `SsrEnginePipelines` + `createSsrPipelines` (samplers, dummy 1x1 views, layouts, shader modules, baseline compute/composite pipelines, and static scratch buffers).
- `packages/render/src/reflections/ssr-targets.ts` (`492` LOC): `SsrEngineState`, `createSsrEngineState`, `drainRetiredSsrTargets`, `ensureSsrTargets`, `releaseSsrTargets`, and `destroySsrState`.
- `packages/render/src/reflections/ssr-prepare.ts` (`339` LOC): `prepareSsrFrame`, `clearSsrWetFlag`, and `readbackSsrWetFlag`.
- `packages/render/src/reflections/ssr-encode.ts` (`293` LOC): `encodeSsrClassify`, `encodeSsrPasses`, `encodeSsrWetComposite`, and async specialized pipeline lookup.
- `packages/render/src/reflections/ssr.ts` (`232` LOC): thin `SsrEngine` facade delegating cleanly and preserving all named exports.
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"packages/render/src/reflections/ssr.ts": 2181`.

## Verification

- Stage-1 off-GPU checks (`0` Chromium): `env -u CI pnpm check --strict --browser=none`, `node tools/check/src/cli.ts`, `@arcward/render` (`src/reflections/`, `src/device/*` Node suites), `@arcward/web` Node/build/bundle-budget, `typecheck`, `biome check`.
- Stage-2 browser checks (queued on `[chromium-slot]`): full `pnpm check` + `env -u CI pnpm --filter @arcward/tool-bench test:browser` (`17/17` metal-3 visual refs).
