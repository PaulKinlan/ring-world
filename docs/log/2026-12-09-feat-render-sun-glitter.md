# 2026-12-09 — High-Altitude Ocean Sun-Glitter Sparkle Road (`?flags=sun-glitter`)

- **Tool / Model:** Antigravity (Gemini 4 Neon), worker `bank-lip`
- **Branch:** `antigravity/feat-render-sun-glitter`
- **Scope:** Strictly inside `packages/render/src/sun-glitter/**` + this log (`6` brand-new files; zero edits to `packages/core`, `water/`, `water-caustics/`, `coastal-surf/`, `reef-shoals/`, `iceberg-drift/`, `kelp-forest/`, `ocean-spouts/`, `lenticular-caps/`, or `pnpm-lock.yaml`).

## What was built
1. **`packages/render/src/sun-glitter/placement.ts`**
   - Auto-discovered behind `export const flag = 'sun-glitter'` at unused `SUN_GLITTER_PASS_ORDER = PASS_ORDER.water + 9` (`289`, cleanly after `ocean-spouts` `288` and before `shore-glow` `290`).
   - Wrap-safe solar-azimuth-aligned ocean glitter road (`16` progressive logarithmic distance rings `75 m .. 9.6 km` × `7` cross-track lanes = up to `112` ocean tiles), warm-frame per-cell + 5° azimuth-bucket cache (`0` probes on hit), zero per-frame heap allocations, and injectable signed bathymetry `SunGlitterHeightSampler` defaulting to `syntheticHeightRaw`.
   - Strictly selects open ocean (`bedH <= -0.5 m`), rejecting dry land, beaches, and O'Neill Option B glass window strips (`isSunGlitterInOneillWindow` using normalized `isOneillWindowStrip(ring, sNorm)` + tile footprint + `1.5%` margin).
   - Strict `0`-draw / `0`-writeBuffer fast-skips on `vacuum` (`density <= 0.02`), `wrecked`, `dry-world`, `night` (`sunVisible <= 0.12` or `sunElev <= 0.01 rad`), `away-from-sun` (analytical solar-azimuth frustum cone check), `no-ocean`, `inactive`, and `zero-viewport`.
2. **`packages/render/src/sun-glitter/sun-glitter.wgsl` & `pass.ts`**
   - Automatic `shader-f16` (`enable f16;`, `sgf16` / `sgvec2..sgvec4`) with `f32` fallback via `buildSunGlitterShaderWgsl`, exact `cylinderCamRelPos`, single instanced draw call (`draw(6, visible)`), coalescing into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport(shared.encoder, w, h)` using `targets?.internalWidth`/`internalHeight` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true` fallback).
   - Continuous world-space Cox-Munk multi-directional gravity + capillary wave normals, algebraic micro-facet diamond sparkle + grazing Schlick Fresnel sheen (zero `pow()`, zero derivatives, strictly ascending `smoothstep`), golden-hour warming at low sun vs diamond silver-gold midday, WCAG-calm additive HDR cap (`<= 0.45`), and exact `0`-byte `reducedMotion` freeze.
3. **`packages/render/src/sun-glitter/{pass.test,pass.browser.test}.ts`**
   - Unit + real Apple Metal 3 WebGPU verification covering golden-hour sparkle concentration along the solar azimuth, live wave twinkle vs exact `0`-byte `reducedMotion` freeze, `away-from-sun`/`night`/`vacuum`/`wrecked`/dry-land `0`-draw skips, O'Neill Option B Window Strip exclusion, reversed-Z foreground occlusion (`0` RGB leak), HiFi-TAA internal viewport coalescing, and `isSoftwareWebGpuAdapter`-guarded 1080p budget.

## Verification & Real-GPU Measurements (Apple Metal 3)
- `biome check packages/render/src/sun-glitter/`: **PASS (4 files, 0 issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `node tools/check/src/cli.ts`: **PASS (16/16 incl. `test-hygiene`)**
- `@arcward/render` Node Vitest (`src/sun-glitter/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (2/2 files, 5/5 tests)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/sun-glitter/pass.browser.test.ts`): **PASS (1/1, `205 ms`, `0` GPU validation errors)**
  - `1080p high` warm `Renderer.frame()` CPU: **`0.105 ms`** (`f16 = true`, `patches = 112`, `cacheHit = true`, `sw = false`, `isSoftwareWebGpuAdapter`-guarded).
