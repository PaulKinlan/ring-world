# 2026-12-10 — M2/M3/M6 Living Sky & High-Altitude Atmospheric Horizon Polish (`packages/render/src/sky/`)

**Tool & Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`.
**Branch:** `antigravity/feat-render-sky-polish`

## Summary

Polished the M2/M3/M6 analytic sky pass (`packages/render/src/sky/`) with exported `shader-f16` WGSL + `usingF16`, power-free high-altitude stratospheric horizon limb clarity, hue-preserving HDR headroom clamping, pass-level `prefers-reduced-motion` sky freeze (overriding live `frame.light` via `sky.localMeta.z < 0` with zero uniform growth), and tracked background prewarm pipeline lifecycle (`pendingSpecializedPipelineCount` + `waitForPendingPipelines()`) while preserving both deterministic night golden frames (`great-night-128x72.json` & `tuned-night-128x72.json`), great-ring float64 precision, and O'Neill cylinder end-cap invariants:

1. **Exported `shader-f16` WGSL, `SKY_HDR_CAP` & Stratospheric Horizon Limb Polish (`sky.wgsl`, `pass.ts`):**
   - Exported `SKY_HDR_CAP = 42.0` and `SKY_SHADER_F16_WGSL = buildSkyShaderWgsl(true)` (reused directly in `init()`), plus `pass.usingF16` getter (reset to `false` in `init()` and `destroy()`).
   - Added hue-preserving `fn skyHdrClamp(rgb: vec3<f32>) -> vec3<f32>` (`<= 42.0`) on final sky output, preserving full `38.0 * ld` solar disc luminance while capping combined disc + corona + glare spikes without hue clipping.
   - Added power-free high-altitude stratospheric horizon limb clarity (`stratLimb`: gated strictly by `airOverR > 1e-6 && eh > airOverR * 0.15 && localSkyLight > 1e-4` — strictly `0` near ground level, at night, and in vacuum; zero `pow()`/new derivatives; strictly ordered `smoothstep(lo < hi)`).
2. **Pass-Level `prefers-reduced-motion` Sky Freeze (`sky.wgsl`, `pass.ts`):**
   - Added `SkyPassOptions { reducedMotion?: boolean }`, `constructor(opts)`, `createSkyPass(opts)`, `pass.reducedMotion` getter, and `pass.setReducedMotion(reduced)`.
   - Freezes `timeS = 0` in `encode()` and sets `d[30] = -1` (`sky.localMeta.z < 0`) so `sky.wgsl`'s `useFrameLight` selects the frozen `sky.fallbackLight` block instead of live `frame.light`, producing an exact byte-identical `0`-px freeze across advancing `ctx.timeS` (even inside a full `Renderer` loop).
3. **Tracked Async Background Prewarm Pipelines (`pass.ts`):**
   - Tracked in-flight `#prewarmSecondary` async compilations in `#pendingPrewarm`, exposing `pendingSpecializedPipelineCount` and `await pass.waitForPendingPipelines()` (cleared on `init()` and `destroy()`), and removed a duplicate `#initIsCapped = false` assignment.
   - Verified existing coalesced & standalone 5-arg `applySharedColorViewport` inside nested `try / finally` view cleanup.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **17/17 PASS** (incl. `wgsl`, `perf-now`, `test-hygiene`, `pr-quality-guards`).
- `biome check packages/render/src/sky/`: **26 files, 0 issues**.
- `tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**.
- `@arcward/render` Node Vitest (`src/sky/{atmosphere,boot,geometry,guards,lifecycle,oneill,overview,wasm}.test.ts`, `src/frame/passes.test.ts`): **9/9 files, 59/59 PASS (`3.21 s`; WASM `standIn = 6.867 ms`, `band = 0.182 ms`, `mips = 0.024 ms`, `factor = 1.00x`)**.
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/sky/pass.browser.test.ts`): **1/1 file, 11/11 PASS (`1,718 ms`, `0` GPU errors)**:
  - `golden great-night-128x72.json`: **`0.74%` (< `1.5%` PASS)**.
  - `golden tuned-night-128x72.json`: **`1.32%` (< `1.5%` PASS)**.
  - `great-ring precision diff`: **`0 vs C/2 = 0.03%`, `0 vs C = 0.00%`**.
  - `sky CPU per frame`: **`0.029 ms` (`factor = 1.00x`)**.
  - `skyPass.usingF16 === true`, `await skyPass.waitForPendingPipelines()` settled (`0` pending), and `setReducedMotion(true)` produced exact byte-identical `0`-px diff across `timeS = 0 -> greatDay * 0.5`.
