# 2026-12-10 — Living-Artefact Sky Signals Render Pass Polish (`?flags=sky-living-artefact-signals`, order `266`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-sky-living-artefact-polish`
- **Scope (`7` files):** strictly `packages/render/src/sky-living-artefact/{signals.wgsl,schedule.ts,schedule.test.ts,pass.ts,lifecycle.test.ts,pass.browser.test.ts}` + this session log. Zero edits to `packages/core`, `packages/render/src/index.ts`, any other pass, prior logs, or `pnpm-lock.yaml`.

## Summary of Changes

1. **Hardware `shader-f16` Bounded Shading + Finite Hue-Preserving HDR Cap (`signals.wgsl`, `pass.ts`):**
   - Added `composeSkyLivingArtefactWgsl(useF16)`, `SKY_LIVING_ARTEFACT_SHADER_WGSL`, `SKY_LIVING_ARTEFACT_SHADER_F16_WGSL`, and `SKY_LIVING_ARTEFACT_HDR_CAP = 6.0`.
   - Kept all ray intersections, `archCoverage`, `pixAng`, angular distances, and Gaussian `exp()` evaluations strictly in `f32`, scoping `sigf16`/`sigvec3` strictly to bounded `[0, 64] * [0, 16]` color scaling (`scaleSignalColor`).
   - Added hue-preserving `NaN`-safe `clampSignalHdr` at a single unified `fs()` exit; zero `pow()` and zero screen-space derivatives (`dpdx`/`dpdy`).
   - Detected `device.features?.has?.('shader-f16')`, committed `usingF16` strictly after the `#initToken`/`#destroyed` guard, and reset `usingF16 = false` in `destroy()`.
2. **Unified 5-Arg `applySharedColorViewport`, Safe Bitflags & Async Pipeline Tracking (`pass.ts`):**
   - Applied 5-arg `applySharedColorViewport(pass, fbW, fbH, ctx.width, ctx.height)` on BOTH standalone and coalesced `sharedColorPass` paths (fixing standalone HiFi-TAA dynamic-resolution sub-rect rendering), while preserving localized scissor tightening and full-internal-rect scissor restoration in `finally` plus nested `try { pass?.end(); } finally { ... }` view cleanup.
   - Replaced bare `GPUShaderStage` / `GPUBufferUsage` globals with safe numeric WebGPU bitflag constants so Node tests run cleanly without global stubs.
   - Added `pendingSpecializedPipelineCount` and `waitForPendingPipelines()` with `#destroyWaiter` cancellation on `destroy()`.
3. **Pass-Level WCAG `reducedMotion` Freeze (`pass.ts`):**
   - Added `SkyLivingArtefactPassOptions` (`{ reducedMotion?: boolean }`), `reducedMotion` getter, `setReducedMotion(enabled)`, and named `createSkyLivingArtefactPass(options?)`.
   - When enabled, passes `motionTimeS = 0` to `evaluateSignalsInto()` and `writeSkyCameraUniforms()`, freezing rendered frames bit-exact (`frozenDiffBytes === 0` across `+60 s`).
4. **O'Neill Option B `3L+3W` Glass-Bay Exclusion for Arch Beacons (`schedule.ts`):**
   - Added `skyLivingArtefactOneillBandPairCount(ring)` (supporting explicit `bands` and defaulted `oneill-banded-v1` `3L+3W`) and `isSkyLivingArtefactSNormInOneillWindow(ring, sNorm)` with `0.015` seam margin.
   - Remaps arch beacons that land in transparent O'Neill Option B window panels onto solid land-band interiors while leaving Option A (`bands: 1`) and open rings 100% bit-identical.

## Verification

- `./node_modules/.bin/biome check packages/render/src/sky-living-artefact/`: **7 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/sky-living-artefact/` + `src/frame/passes.test.ts`): **4/4 files, 23/23 PASS (`2.25 s`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/sky-living-artefact/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`169 ms`, `0` GPU validation errors, `f16=true`, `sw=false`, `draws=1`, `frozenDiffBytes=0`)**
