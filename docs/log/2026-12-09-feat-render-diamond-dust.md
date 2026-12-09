# 2026-12-09 — Sunlit Frigid-Air Alpine Diamond-Dust Ice Crystal Sparkle (`?flags=diamond-dust`)

- **Tool / Model:** Antigravity (Gemini 4 Neon), worker `bank-lip`
- **Branch:** `antigravity/feat-render-diamond-dust`
- **Scope:** Strictly inside `packages/render/src/diamond-dust/**` + this log (`6` brand-new files; zero edits to `packages/core`, `alpine-spindrift/`, `meadow-fireflies/`, `blossom-drift/`, `lenticular-caps/`, `sun-glitter/`, `fog-bow/`, `ice-halo/`, `sun-pillars/`, or `pnpm-lock.yaml`).

## What was built
1. **`packages/render/src/diamond-dust/placement.ts`**
   - Auto-discovered behind `export const flag = 'diamond-dust'` at unused `DIAMOND_DUST_PASS_ORDER = PASS_ORDER.clouds + 48` (`358`, strictly after `fog-bow` `357` and before `post`).
   - Climate-adapted snowline (`computeDiamondDustSnowlineM`: `~175 m` cooler stars -> `~260 m` yellow sun -> `~380 m` hotter stars; scaled on closed O'Neill cylinders).
   - Wrap-safe near-camera frigid-air alpine volume (`16 m` cells, `±3` cells = `±48 m` radius, up to `192` floating ice crystals), warm-frame `0`-probe per-cell cache, zero per-frame heap allocations, and injectable `DiamondDustHeightSampler` defaulting to `syntheticHeightAt`.
   - Strictly excludes warm lowlands & oceans (`< snowlineM`), high altitude (`AGL > 180 m`), and O'Neill Option B glass window strips (`isDiamondDustInOneillWindow` using normalized `isOneillWindowStrip(ring, sNorm)` + `1.5%` margin).
   - Strict `0`-draw / `0`-writeBuffer fast-skips on `vacuum` (`density <= 0.02`), `wrecked`, `night` (`sunVisible <= 0.12` or `sunElev <= 0.02 rad`), `high-altitude`, `warm-air`, `inactive`, and `zero-viewport`.
2. **`packages/render/src/diamond-dust/diamond-dust.wgsl` & `pass.ts`**
   - Automatic `shader-f16` (`enable f16;`, `ddf16` / `ddvec2..ddvec4`) with `f32` fallback via `buildDiamondDustShaderWgsl`, exact `cylinderCamRelPos`, left-handed Arcward billboard basis (`camRight = (-sy, cy, 0)`), single instanced draw call (`draw(6, visible)`), coalescing into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport(shared.encoder, w, h)` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true` fallback).
   - Icy-white diamond cores with delicate cyan/gold 4-point prismatic diffraction cross-flares, gentle alpine drift + hexagonal plate tumble twinkle (zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`), WCAG-calm additive HDR cap (`<= 0.38`), and exact `0`-byte `reducedMotion` freeze.
3. **`packages/render/src/diamond-dust/{pass.test,pass.browser.test}.ts`**
   - Unit + real Apple Metal 3 WebGPU verification covering star-luminosity snowline scaling, live drift/twinkle vs exact `0`-byte `reducedMotion` freeze, O'Neill Option B Window Strip exclusion, `warm-air`/`high-altitude`/`night`/`vacuum`/`wrecked` `0`-draw skips, reversed-Z foreground occlusion (`0` RGB leak), HiFi-TAA internal viewport coalescing, and `isSoftwareWebGpuAdapter`-guarded 1080p budget.

## Verification & Real-GPU Measurements (Apple Metal 3)
- `biome check packages/render/src/diamond-dust/`: **PASS (4 files, 0 issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `node tools/check/src/cli.ts`: **PASS (16/16 incl. `test-hygiene`)**
- `@arcward/render` Node Vitest (`src/diamond-dust/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (2/2 files, 5/5 tests)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/diamond-dust/pass.browser.test.ts`): **PASS (1/1, `243 ms`, `0` GPU validation errors)**
  - `1080p high` warm `Renderer.frame()` CPU: **`0.130 ms`** (`f16 = true`, `crystals = 109`, `cacheHit = true`, `sw = false`, `isSoftwareWebGpuAdapter`-guarded).
