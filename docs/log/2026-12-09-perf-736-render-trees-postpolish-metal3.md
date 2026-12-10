# Metal 3 post-#3772 `trees/` profiling and defensive guard hygiene

- **Date:** 2026-12-09
- **Agent / Tool:** `[antigravity render-trees]`
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-trees-postpolish-metal3`

## Summary

Profiled the live `@arcward/render` `packages/render/src/trees/` pipelines post-`#3772` on real Apple Metal 3 (`chromium`, `shader-f16: true`, `timestamps: true`, `2560x1440`, serialized `20`-frame ABBA interleaving with compute clock-lock warmups and read-only prepass depth) across all six GPU stages (`treeMesh`, `treeMeshPrepass`, `treeImp`, `treeImpPrepass`, `treeCull`, `treeShadowCull` / `treeShadowDraw`), kept `0` `.wgsl` edits because every WGSL shader is already Pareto-optimal with `< 5%` lossless headroom, hardened pipeline creation fallbacks and pre-`writeBuffer` encoder/shared-pass guards across `TreePass`, `ImpostorAtlas`, and `TreeShadowCaster`, and added deterministic regression assertions.

## Apple Metal 3 X-Ray Findings (`R1`, `0` GPU errors)

Measured on real Apple Metal 3 (`2560x1440`, `hasF16: true`, `0` uncaptured GPU errors) using live-composed shaders from `pass.ts` and `shadow-caster.ts`:

| Stage | Baseline IQM (ms) | Self Pair Med | Ablation / Candidate | Result (Pair Med / IQM) | Verdict |
| --- | --- | --- | --- | --- | --- |
| `treeMesh_1440` (`4` draws, `2,304,712` active px) | `0.5177` | `+0.42%` | `x_noop` (stub `fsOpaque`) | `-15.25%` (`-3.81%` IQM) | `85%` vertex/raster bound; sub-stages below `< 5%` (`x_no_foliage -1.57%`, `x_no_ambient -0.51%`, `x_no_shadow -4.72%`). Keep `0` `.wgsl` edits. |
| `treeMeshPrepass_1440` (`2` draws) | `0.1559` | `+0.34%` | `x_noop` (stub `fsPrepassOpaque`) | `-0.85%` (`-1.99%` IQM) | Vertex/TBDR depth bound; `0` fragment ALU headroom. |
| `treeImp_1440` (`1` draw, `291,600` active px from `h = 85 m` overlook) | `0.2686` | `+0.80%` | `x_noop` (stub `fsEqual`) | `-8.00%` (`-8.89%` IQM) | Total fragment lighting ceiling is `~8%`; `x_no_foliage -0.06%`, `x_no_normtex -0.40%`, `x_no_shadow -2.64%`. Keep `0` `.wgsl` edits. |
| `treeImpPrepass_1440` (`1` draw, `IMP_ALLOW_CLOSE_NORMAL: 0`) | `0.5848` | `-0.13%` | `x_noop` / `x_no_dither_noise` | `-18.58%` / `-1.64%` | `x_noop` reflects required billboard `discard` TBDR HSR disable (`albedoSample.a < 0.45` + `treeDitherKeep`); `x_no_dither_noise` is `-1.64%`. Keep `0` `.wgsl` edits. |
| `treeCull` (`4` dispatches) | `0.02075` (`p50`) | — | — | — | Compute launch-bound (`~21 us`). |
| `treeShadowCull` (`4` dispatches) | `0.01621` (`p50`) | — | — | — | Compute launch-bound (`~16 us`). |
| `treeShadowDraw` (`2` draws) | `0.06985` | — | `shSyncTaylor` (`treeShadowSincSafe` Taylor sinc) | `+0.40%` (`0.06985 -> 0.07031 ms`) | `< 5%` gain (`+0.40%`); rejected cleanly with `0` edits to `shadow-draw.wgsl`. |

SwiftShader parity dry-run (`256x144`, `shader-f16: false`) also passed with `errors: []`, `treeMesh_1440` `activePx: 23,040`, and `treeImp_1440` `activePx: 2,906`.

## Defensive Guard Hygiene & Regression Tests

1. **`packages/render/src/trees/pass.ts`:**
   - Added sync `device.createComputePipeline` / `device.createRenderPipeline` fallbacks inside `TreePass.init()` when `createComputePipelineAsync` / `createRenderPipelineAsync` are absent on a device.
   - Moved pipeline, `canCoalesce` (`Boolean(reused && useEqual && shared?.encoder && shared.hasDepth)`), and `canStandalone` (`Boolean(ctx.colorView && ctx.depthView && typeof ctx.encoder?.beginRenderPass === 'function')`) validation ahead of `#prepareCull(ctx)` in `TreePass.encode()`, preventing wasted queue uploads and throws when neither coalesced nor standalone rendering is available.
   - Added `!ctx.encoder || typeof ctx.encoder.beginComputePass !== 'function'` to `#prepareCull(ctx)` before `writeBuffer`, mesh buffer uploads, or compute passes, and guarded `impostors.encodePending` with `typeof ctx.encoder.beginRenderPass === 'function'`.
2. **`packages/render/src/trees/impostors.ts`:**
   - Added sync `device.createRenderPipeline` fallback in `ImpostorAtlas.create()` when `createRenderPipelineAsync` is absent.
3. **`packages/render/src/trees/shadow-caster.ts`:**
   - Added sync `device.createComputePipeline` / `device.createRenderPipeline` fallbacks in `TreeShadowCaster.create()`.
   - Guarded `!ctx.encoder || typeof ctx.encoder.beginComputePass !== 'function'` at entry to `TreeShadowCaster.prepareShadow()` ahead of `#syncBucketUniforms` and all `queue.writeBuffer` calls.
4. **`packages/render/src/trees/lifecycle.test.ts`:**
   - Added deterministic unit coverage verifying sync pipeline creation counts (`8` compute, `11` render across `TreePass`, `ImpostorAtlas`, and `TreeShadowCaster`), zero `queue.writeBuffer` calls and zero throws on `{}` encoders in `preparePrepass`, `encode`, and `prepareShadow`, and clean standalone fallback (and no-op guard) when `sharedColorPass.encoder` is `undefined`.

## Verification

- `pnpm exec biome check --vcs-enabled=false packages/render/src/trees/pass.ts packages/render/src/trees/shadow-caster.ts packages/render/src/trees/impostors.ts packages/render/src/trees/lifecycle.test.ts`
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node --repeats 25 src/trees/lifecycle.test.ts`
- `pnpm --filter @arcward/render exec vitest run --project node src/trees`
- Full `pnpm --filter @arcward/render exec vitest run --project node`
- Sequential `chromium-isolated --no-file-parallelism` browser tests (`src/trees/pass.browser.test.ts` `12/12`, `src/shadows/lit-wiring.browser.test.ts` `3/3`, `src/ambient/wiring.browser.test.ts` `4/4`, `src/wgsl/wgsl-compile.browser.test.ts` `1/1`, total `20/20` PASS)
- `node --experimental-strip-types tools/check/src/cli.ts` (`17/17` PASS)
- `pnpm --filter @arcward/tool-check test`
- `pnpm --filter @arcward/web run build`
