# 2026-12-10 — M3 Living Ocean, River & Alpine Lake Sun-Glint Polish (`packages/render/src/water/`)

**Tool & Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`.
**Branch:** `antigravity/feat-render-water-polish`

## Summary

Completed the M3 Natural Terrain Rendering Triad (`trees/` + `groundcover/` + `water/`) by polishing `packages/render/src/water/` with power-free capillary wave sun-glint, hue-preserving HDR headroom clamping, pass-level `prefers-reduced-motion` wave freeze, exported `WATER_SHADER_F16_WGSL` + `usingF16`, and tracked async specialized pipeline lifecycle (`pendingSpecializedPipelineCount` + `waitForPendingPipelines()`) while preserving all existing reflection, prepass, bathymetry, O'Neill Option B, and WASM invariants:

1. **Power-Free Star-Tinted Capillary Wave Micro-Glint & Hue-Safe HDR Cap (`water.wgsl`, `pass.ts`):**
   - Exported `WATER_HDR_CAP = 6.0` and `WATER_SHADER_F16_WGSL` (`enable f16;` variant reused directly in `init()`).
   - Added hue-preserving `fn waterHdrClamp(rgb: wvec3) -> wvec3` (`<= 6.0`) on the final water color output so vivid sun glints stay star-tinted instead of channel-clipping hue.
   - Added a power-free, zero-fetch star-tinted capillary wave micro-glint lobe (`capGlint`) for near/mid-field rivers, alpine lakes, and coastal coves (`capFade = 1.0 - smoothstep(25.0, 260.0, distM)`, `ndoth^32`, modulated by grazing Fresnel and `foamNoise`, strictly `0` at night and in heavy foam; zero `pow()`/derivatives; strictly ordered `smoothstep(lo < hi)`).
2. **Pass-Level `prefers-reduced-motion` Wave & Flow Freeze (`pass.ts`):**
   - Added `reducedMotion?: boolean` to `WaterPassOptions`, `pass.reducedMotion` getter, and `pass.setReducedMotion(reduced)`.
   - Freezes `p[11] = 0` (`windWaveGain`) and `p[15] = 0` (`safeTimeS`) in `#prepare()` without overwriting `#windWaveGain` or `#explicitTimeS`, producing an exact byte-identical `0`-px freeze across advancing `timeS`.
3. **Explicit `usingF16` & Tracked Async Specialized Pipelines (`pass.ts`):**
   - Added `pass.usingF16` (set in `init()` when `device.features.has('shader-f16')`, reset to `false` in `destroy()`).
   - Tracked all in-flight `createRenderPipelineAsync` specialized variant compilations in `#pendingSpecialized`, exposing `pass.pendingSpecializedPipelineCount` and `await pass.waitForPendingPipelines()` (cleared in `destroy()`).

## Verification & Measurements

- `node tools/check/src/cli.ts`: **17/17 PASS** (incl. `wgsl`, `perf-now`, `test-hygiene`, `pr-quality-guards`).
- `biome check packages/render/src/water/`: **14 files, 0 issues**.
- `tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**.
- `@arcward/render` Node Vitest (`src/water/{math,tiles,prepass,pass,wasm}.test.ts`, `src/frame/passes.test.ts`): **6/6 files, 42/42 PASS (`1.50 s`; WASM `pack = 0.0642 ms`, `ripple = 0.5732 ms`, `factor = 1.00`)**.
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/water/pass.browser.test.ts`): **1/1 file, 5/5 PASS (`1,631 ms`, `0` GPU errors)**:
  - `warm frame CPU = 0.090 ms` (`f16 = true`, `sw = false`, `shallowRGB = 144.3/203.0/194.4`, `deepRGB = 21.6/64.6/92.7`).
  - `water.usingF16 === true`, `await water.waitForPendingPipelines()` settled cleanly (`pendingSpecializedPipelineCount === 0`), and `water.setReducedMotion(true)` produced exact byte-identical `0`-px diff across `timeS = 43,200 -> 43,260 s`.
