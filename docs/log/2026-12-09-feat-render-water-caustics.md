# 2026-12-09 — Shallow-Lagoon Sunlit Caustic Lattice Shimmer (`?flags=water-caustics`)

- **Tool / Model:** Antigravity (Gemini 4 Neon), worker `bank-lip`
- **Branch:** `antigravity/feat-render-water-caustics`
- **Scope:** Strictly inside `packages/render/src/water-caustics/**` + this log (`6` brand-new files; zero edits to `packages/core`, `water/`, `coastal-surf/`, `reef-shoals/`, `sky-rainbow/`, `alpine-spindrift/`, or `pnpm-lock.yaml`).

## What was built
1. **`packages/render/src/water-caustics/placement.ts`**
   - Auto-discovered behind `export const flag = 'water-caustics'` at unused `WATER_CAUSTICS_PASS_ORDER = PASS_ORDER.water + 3` (`283`, cleanly between `water` `280` and `coastal-surf` `284` / `reef-shoals` `285` / `sea-traffic` `286`).
   - Wrap-safe `24 m` shallow-lagoon probe grid (`±8` cells = `±192 m`, seamless across `s = 0 / C` via `floorMod`/`wrapDeltaS`), warm-frame per-cell cache (`0` probes on hit), zero per-frame heap allocations, up to `128` nearest overlapping floor patches (`radius = 16.5 m`), injectable signed bathymetry `WaterCausticsHeightSampler` defaulting to `syntheticHeightRaw`.
   - Selects clear shallow lagoon floors (`bedH ∈ [-10.0 m, -0.3 m]`), strictly excludes dry land (`> -0.3 m`), deep ocean (`< -10.0 m`), and O'Neill Option B glass window strips (`isCausticInOneillWindow` using normalized `isOneillWindowStrip(ring, sNorm)` + patch radius + `1.5%` strip margin).
   - Strict `0`-draw / `0`-writeBuffer fast-skips on `vacuum` (`density <= 0.02`), `wrecked`, `dry-world`, `high-altitude` (`> 260 m`), `night` (`sunVisible <= 0.12` or `sunElev <= 0.04 rad`), `no-shallows`, `inactive`, and `zero-viewport`.
2. **`packages/render/src/water-caustics/water-caustics.wgsl` & `pass.ts`**
   - Automatic `shader-f16` (`enable f16;`, `wcf16` / `wcvec2..wcvec4`) with `f32` fallback via `buildWaterCausticsShaderWgsl`, exact `cylinderCamRelPos`, single instanced draw call (`draw(6, visible)`), coalescing into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport(shared.encoder, w, h)` using `targets?.internalWidth`/`internalHeight` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true` fallback).
   - Continuous world-space dual-phase refractive wave-interference caustic lattice (zero `pow()`, zero derivatives, strictly ascending `smoothstep`), subtle chromatic RGB phase offset along sun direction, depth-dependent turquoise water absorption, WCAG-calm additive HDR cap (`<= 0.24`), and exact `0`-byte `reducedMotion` freeze.
3. **`packages/render/src/water-caustics/{pass.test,pass.browser.test}.ts`**
   - Unit + real Apple Metal 3 WebGPU verification covering caustic filament contrast, live animation vs exact `0`-byte `reducedMotion` freeze, shallow-vs-deep turquoise shift, O'Neill Option B Window Strip `0`-draw exclusion, reversed-Z foreground occlusion (`0` RGB leak), fast-skips, HiFi-TAA internal viewport coalescing, and `isSoftwareWebGpuAdapter`-guarded 1080p performance budget.

## Verification & Real-GPU Measurements (Apple Metal 3)
- `biome check packages/render/src/water-caustics/`: **PASS (4 files, 0 issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `node tools/check/src/cli.ts`: **PASS (15/15)**
- `@arcward/render` Node Vitest (`src/water-caustics/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (2/2 files, 5/5 tests)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/water-caustics/pass.browser.test.ts`): **PASS (1/1, `133 ms`, `0` GPU validation errors)**
  - `1080p high` warm `Renderer.frame()` CPU: **`0.075 ms`** (`f16 = true`, `patches = 128`, `cacheHit = true`, `sw = false`, `isSoftwareWebGpuAdapter`-guarded).
