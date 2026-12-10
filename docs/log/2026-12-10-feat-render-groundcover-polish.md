# 2026-12-10 — M3 Living Meadow Groundcover & Rocks Subsurface/Sunlit Polish (`packages/render/src/groundcover/`)

**Tool & Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`.
**Branch:** `antigravity/feat-render-groundcover-polish`

## Summary

Polished the M3 procedural groundcover & boulder renderer (`packages/render/src/groundcover/`) with hardware `shader-f16` lighting, power-free backlit grass-blade subsurface warmth & grazing tip catchlight, hue-preserving HDR headroom clamping, bit-exact `reducedMotion` wind-phase freezing, and dynamic-resolution / throw-safe standalone render pass hygiene while preserving the deterministic golden frame (`groundcover-128x72.json`), O'Neill Option B exclusion, and Prepass `depthCompare: 'equal'` invariants:

1. **Hardware `shader-f16` + Power-Free Blade Tip Catchlight, Star-Tinted Ground Bounce & Hue-Safe HDR Cap (`groundcover.wgsl`, `rock.wgsl`, `pass.ts`):**
   - Exported `GROUNDCOVER_HDR_CAP = 3.2`, `GROUNDCOVER_F32_ALIASES_WGSL`, `GROUNDCOVER_F16_ALIASES_WGSL`, `buildGroundCoverShaderWgsl(useF16)`, `buildGroundCoverRockShaderWgsl(useF16)`, `GROUNDCOVER_SHADER_F16_WGSL`, and `GROUNDCOVER_ROCK_SHADER_F16_WGSL`.
   - Upgraded hemisphere fill (`skyFill`, star-tinted `groundFill` via `sunWarmth`) and backlit subsurface `translucent` + power-free grazing blade-tip catchlight (`tipRim`, gated strictly by `sunVis > 1e-4`, `sh > 0.0`, `lv > 1e-4` — `0` at night and in shadow; zero `pow()`/derivatives; strictly ordered `smoothstep(0.45, 0.98, lv)`) to native `gcf16`/`gcvec3`.
   - Wrapped grass, pollen, and rock lit outputs in hue-preserving `gcHdrClamp(rgb)` / `rockHdrClamp(rgb)` (`<= 3.2`).
   - Auto-selects `f16` grass and rock lit pipelines in `GroundCoverPass.init()` when `device.features.has('shader-f16')`, exposing `pass.usingF16` (reset to `false` in `#destroyGpuResources()`).
2. **Bit-Exact `reducedMotion` Wind-Phase Freeze (`pass.ts`):**
   - Freezes `phaseTimeS = 0` and `prevPhaseTimeS = 0` passed to `computeWindPhasesInto(...)` under `reducedMotion`, keeping `params.wind` and `params.prevWind` uniform bytes bit-identical (`0`-byte diff) across advancing `timeS` in addition to zeroing `windStrength`, `dt`, `motionScale`, and `microTimeS`.
3. **Standalone Scaled Viewport & Throw-Safe Attachment Cleanup (`pass.ts`):**
   - Unified both coalesced (`sharedColorPass`) and standalone `beginRenderPass(desc)` paths onto 5-arg `applySharedColorViewport(rp, ctx.targets?.internalWidth, ctx.targets?.internalHeight, ctx.width, ctx.height)`.
   - Nested `try { rpass?.end(); } finally { ... }` so `#color.view`, `#depth.view`, and `#depthReadOnly.view` are guaranteed cleared even if `beginRenderPass` or `rpass.end()` throws.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **17/17 PASS** (incl. `wgsl`, `perf-now`, `test-hygiene`, `pr-quality-guards`).
- `biome check packages/render/src/groundcover/`: **13 files, 0 issues**.
- `tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**.
- `@arcward/render` Node Vitest (`src/groundcover/{species,culling,cell,pass}.test.ts`, `src/trees/lifecycle.test.ts`, `src/frame/passes.test.ts`): **6/6 files, 41/41 PASS (`862 ms`)**.
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/groundcover/pass.browser.test.ts`): **1/1 file, 11/11 PASS (`6,083 ms`, `0` GPU errors)**:
  - Deterministic golden frame (`groundcover-128x72.json`): **PASS (`diffPct < 1.5%`)**.
  - `groundcover render.f16` & `groundcover rock render.f16` compiled cleanly on real Apple Metal 3 `shader-f16` (`pass.usingF16 === true`).
  - `reducedMotion` freeze: **exact `0`-px diff** across advancing `timeS` & wind changes.
  - Metal 3 `1080p high` `gpu.groundcover`: **PASS (`p50 = 1.4148 ms < 3.5 ms` CI threshold)**; shoreline (`4,991` clumps, `198` pebbles), forest-floor (`233` mossy stones, `42` litter/pollen), rocky slope (`576` boulders), and O'Neill Option B glass-strip exclusion (`0` window pixels) all **PASS**.
