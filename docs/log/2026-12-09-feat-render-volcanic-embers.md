# 2026-12-09 — Rising Volcanic Caldera Incandescent Embers & Ash Drift (`?flags=volcanic-embers`)

- **Tool / Model:** Antigravity (Gemini 4 Neon), worker `bank-lip`
- **Branch:** `antigravity/feat-render-volcanic-embers`
- **Scope:** Strictly inside `packages/render/src/volcanic-embers/**` + this log (`6` brand-new files; zero edits to `packages/core`, `geothermal-plumes/`, or `pnpm-lock.yaml`).

## What was built
1. **`packages/render/src/volcanic-embers/placement.ts`**
   - Auto-discovered behind `export const flag = 'volcanic-embers'` at unused `VOLCANIC_EMBERS_PASS_ORDER = PASS_ORDER.clouds + 51` (`361`, strictly after `halo-sundogs` `360` and before `post`).
   - Wrap-safe concentric-shell `64 m` volcanic vent / rocky ridge grid (`±7` cells = `±448 m`, filling closest vents around the camera first), warm-frame `0`-probe per-cell cache, zero per-frame heap allocations, and injectable `VolcanicEmbersHeightSampler` defaulting to `syntheticHeightAt`.
   - Generator-aware volcanic selection: richer ember density on `volcanic-caldera-v1` (up to `224` embers), selective high-relief rocky ridge vents on other rings (up to `160` embers), strict `0`-draw `'non-volcanic'` skip on `glacial-icecap-v1` and `coral-atoll-v1`.
   - Strictly excludes oceans, flat lowlands, high altitudes (`AGL > 1,200 m`), and O'Neill Option B glass window strips (`isEmberInOneillWindow` supporting both even `bands: 6` and odd `bands: 3`, with `1.5%` margin), plus `vacuum` (`density <= 0.02`), `wrecked`, `inactive`, and `zero-viewport` `0`-draw fast-skips.
   - Dramatic twilight/night crimson-gold glow (`glowGain -> 1.0`) vs subtle warm daytime sparks (`glowGain ~ 0.55`).
2. **`packages/render/src/volcanic-embers/volcanic-embers.wgsl` & `pass.ts`**
   - Automatic `shader-f16` (`enable f16;`, `vef16` / `vevec2..vevec4`) with `f32` fallback via `buildVolcanicEmbersShaderWgsl`, exact `cylinderCamRelPos`, left-handed Arcward billboard basis (`camRight = (-sy, cy, 0)`), single instanced draw call (`draw(6, visible)`), coalescing into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport(shared.encoder, w, h)` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true` fallback).
   - Helically rising, vertically-streaked molten white-gold -> amber -> crimson embers with algebraic `x^4` flicker (zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`), WCAG-calm additive HDR cap (`<= 0.55`), and exact `0`-byte `reducedMotion` freeze.
3. **`packages/render/src/volcanic-embers/{pass.test,pass.browser.test}.ts`**
   - Unit + real Apple Metal 3 WebGPU verification covering night-vs-day glow contrast, live rising spiral/flicker vs exact `0`-byte `reducedMotion` freeze, O'Neill Option B even (`6`) & odd (`3`) window-strip exclusion, `non-volcanic`/`high-altitude`/`vacuum`/`wrecked`/flat-ocean `0`-draw skips, reversed-Z foreground occlusion (`0` RGB leak), HiFi-TAA internal viewport coalescing, and `isSoftwareWebGpuAdapter`-guarded 1080p budget.

## Verification & Real-GPU Measurements (Apple Metal 3)
- `biome check packages/render/src/volcanic-embers/`: **PASS (4 files, 0 issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `node tools/check/src/cli.ts`: **PASS (16/16 incl. `test-hygiene`)**
- `@arcward/render` Node Vitest (`src/volcanic-embers/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (2/2 files, 5/5 tests)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/volcanic-embers/pass.browser.test.ts`): **PASS (1/1, `206 ms`, `0` GPU validation errors)**
  - `1080p high` warm `Renderer.frame()` CPU: **`0.080 ms`** (`f16 = true`, `embers = 224`, `cacheHit = true`, `sw = false`, `isSoftwareWebGpuAdapter`-guarded).
