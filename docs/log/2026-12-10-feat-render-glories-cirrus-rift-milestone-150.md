# 2026-12-10 — Milestone #150: Polish `cloud-glories`, `cirrus-wisps`, and `galactic-rift` Render Passes

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
**Branch:** `antigravity/feat-render-glories-cirrus-rift-milestone-150`

## Summary

Cohesive 3-pass WebGPU sky-optics render polish bundle (**Milestone #150**) covering `packages/render/src/{cloud-glories,cirrus-wisps,galactic-rift}/**`:

1. **`cloud-glories/` (`?flags=cloud-glories`, order `314`):**
   - `cloud-glories.wgsl`: removed `discarded` wording from comments; replaced bare `normalize(...)` calls in `vsMain` and `fsMain` with Metal-3 ordered finite length-squared + `inverseSqrt` guards; replaced degenerate `(0, 0, z, 1)` empty-quad fallback and invalid-strength/antiDir vertices with offscreen `vec4<f32>(2.0, 2.0, 0.0, 1.0)`; clamped `starCol`/`scaleVal` prior to `f16` casts; added hue-preserving Metal-3-safe `clampCloudGloriesHdr` using `safeCap / max(peak, 1e-6)`.
   - `types.ts` & `model.ts`: exported `cloudGloriesOneillBandPairCount` (supporting defaulted `generator: 'oneill-banded-v1' -> 3`, capped `<= 12`, wired into `resolveCloudGloriesHabitatMode` and `isCloudGloryInOneillWindow`) and overflow-safe `wrapCloudGloriesAbsS` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`); trimmed lowercase `'wrecked'`; froze `lightAtInto` under `reducedMotion`; replaced negative-prone `timeS % 3600` with `floorMod(timeS, 3600)` (`-0 -> 0`).
   - `pass.ts`: `#initToken`-guarded async-to-sync + `shader-f16 -> f32` compile fallback + post-`createBuffer` abort guard; allowed coalesced `sharedColorPass` draws without standalone `colorView`/`beginRenderPass`; added zero-alloc bit-exact `Uint32Array` uniform upload dedup (`lastUploadedBytes === 0` steady state).

2. **`cirrus-wisps/` (`?flags=cirrus-wisps`, order `390`):**
   - `cirrus-wisps.wgsl`: switched missing-depth / invalid-strength VS clip-reject from `z = 2.0` to offscreen `z = 0.0` (`select(p.x/y, 2.0, inactive)`); replaced bare `normalize(...)` with ordered finite `rawLen2` + `inverseSqrt`; clamped `twilight`/`lum` prior to `f16` casts; replaced channel-desaturating `min(..., maxHdr)` with hue-preserving Metal-3-safe `clampCirrusWispsHdr` using `safeCap / max(peak, 1e-6)`.
   - `model.ts`: exported overflow-safe `wrapCirrusWispsAbsS` and `cirrusWispsOneillBandPairCount` (defaulted `generator: 'oneill-banded-v1' -> 3`, capped `<= 12`); trimmed lowercase `'wrecked'`; froze `lightAtInto` under `effectiveReducedMotion`.
   - `pass.ts`: `#initToken`-guarded async-to-sync + `shader-f16 -> f32` fallback + post-`createBuffer` abort guard; moved `!layout`/coalesced/standalone guards strictly before `writeBuffer`; added bit-exact `Uint32Array` uniform upload dedup (`lastUploadedBytes === 0` steady state).

3. **`galactic-rift/` (`?flags=galactic-rift`, order `382`):**
   - `galactic-rift.wgsl`: switched all VS early-cull returns from `vec4<f32>(2.0, 2.0, 2.0, 1.0)` to offscreen `vec4<f32>(2.0, 2.0, 0.0, 1.0)` and gated invalid `strength` / missing `depthTex` in `vs_main`; guarded `r2` and `strength` with ordered finite checks before `inverseSqrt(r2)`; clamped `armLum`/`coreLum` prior to `f16` casts; replaced channel-desaturating `min(..., maxHdr)` with hue-preserving Metal-3-safe `clampGalacticRiftHdr` using `safeCap / max(peak, 1e-6)`.
   - `model.ts`: exported overflow-safe `wrapGalacticRiftAbsS` and `galacticRiftOneillBandPairCount` (defaulted `generator: 'oneill-banded-v1' -> 3`, capped `<= 12`); trimmed lowercase `'wrecked'`; froze `lightAtInto` under `effectiveReducedMotion`.
   - `pass.ts`: `#initToken`-guarded async-to-sync + `shader-f16 -> f32` fallback + post-`createBuffer` abort guard; moved `!layout`/coalesced/standalone guards strictly before `writeBuffer`; added bit-exact `Uint32Array` uniform upload dedup (`lastUploadedBytes === 0` steady state).

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/cloud-glories/ packages/render/src/cirrus-wisps/ packages/render/src/galactic-rift/`: 15 files, 0 issues
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` & `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/render` Node Vitest (`src/{cloud-glories,cirrus-wisps,galactic-rift}/pass.test.ts src/frame/passes.test.ts`): 4/4 files, 21/21 PASS (`1.30 s`)
  - `packCloudGloriesInto`: `0.0009 ms/frame` (budget `< 0.05 ms`)
  - `packCirrusWispsInto`: `0.02000 ms/frame` (`20000.0 ns`, budget `< 0.05 ms`)
  - `packGalacticRiftInto`: `0.01862 ms/frame` (`18625.0 ns`, budget `< 0.05 ms`)
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/{cloud-glories,cirrus-wisps,galactic-rift}/pass.browser.test.ts`): 3/3 files, 6/6 PASS (`2.43 s`, `0` GPU validation errors, `f16=true`, `software=false`, `lastUploadedBytes === 0` steady state under `reducedMotion`):
  - `gpu.cloud-glories` 1080p high: `p50 = 0.1680 ms, p95 = 0.7278 ms`
  - `cirrus-wisps` 1080p high CPU encode: `0.0500 ms`
  - `galactic-rift` 1080p high CPU encode: `0.0800 ms`
