# 2026-12-10 — M6 Rim-Port Spinward Launch Plumes & Orbital Ascent Contrails (`?flags=rim-launch-plumes`)

**Agent:** `[antigravity gemini-4-neon]`
**Branch:** `antigravity/feat-render-rim-launch-plumes`
**Refs:** `#1394`, `#2219`, `docs/design/29-leaving-the-ring.md`

## What I Built
Added a new opt-in M6 render pass strictly inside `packages/render/src/rim-launch-plumes/**` (`?flags=rim-launch-plumes`, auto-discovered at unused pass order `339 = PASS_ORDER.clouds + 29`, strictly after `BuildersGatePass` `337` and `SystemSpacePass` `335`):

- **`types.ts` & `model.ts`:**
  - `resolveRimLaunchHabitatMode(ring)` normalizing `open-ring`, `oneill-option-a`, and `oneill-option-b` (even `6` & odd `3` bands via `windowBandPairCount`).
  - Deterministic spinward rim-port corridor placement on open Ringworlds and axial end-cap docking hub placement on O'Neill Cylinders, with smooth atmospheric vs vacuum coupling (`airFactor`), sunlit twilight/day contrail illumination, and `0`-draw skips for wrecked, underground (`h < -2 m`), disabled, and zero-viewport frames.
  - Analytic `O(1)` O'Neill Option B barrel Window Strip mask (`rimLaunchWindowMask`), automatically unmasked above `0.65 * R` orbital exterior space.
  - Zero per-frame heap allocations (`createRimLaunchScratch()`, `createRimLaunchPackResult()`) and exact `0`-byte `reducedMotion` freeze (`animTimeS = 0`).
- **`rim-launch-plumes.wgsl` & `pass.ts`:**
  - Dual `shader-f16` (`rl_f`/`rl_vec3`) + `f32` fallback, power-free math (zero `pow()`, zero derivatives), strictly ordered `smoothstep(lo < hi)`, hue-preserving HDR ceiling (`<= 0.55`).
  - Fast elevation-band (`ray.z < minRayZ || ray.z > maxRayZ`) and Option B barrel early-outs strictly **before** `textureLoad(depthTex)`, followed by reversed-Z open-sky depth occlusion (`sceneDepth > 1e-6`).
  - Two staggered curved spinward launch trajectories per corridor: warm amber-apricot atmospheric plasma-plume base fading into sunlit pearl-blue contrails (atmospheric rings) or crisp sapphire-white ion-drive ribbons (vacuum rings), crowned by ascending orbital jump-ship engine glints.
  - Coalesces into `ctx.sharedColorPass`, pairs standalone `beginRenderPass` with `applySharedColorViewport(rp, w, h)` inside nested `try / finally` (`#colorAttachment.view` always cleared on encode & `destroy()`), zero raw `performance.now()` in `encode()` (`17/17` `tools/check` clean).

## Verification & Measurements (Real Apple Metal 3 Hardware GPU)
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `pr-quality-guards`)
- `biome check packages/render/src/rim-launch-plumes/`: **0 issues** (`5` files)
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/rim-launch-plumes/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 8/8 PASS** (`packRimLaunchPlumesInto normalised = 0.01475–0.02129 ms/frame`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/rim-launch-plumes/pass.browser.test.ts`): **1/1 file, 1/1 PASS (`351 ms`, `0` GPU validation errors, `f16 = true`)** — atmospheric contrails (`litPixels > 80`), vacuum ion ribbons (`litPixels > 20`, `diffPixels > 50`), reversed-Z foreground occlusion (`0` lit pixels), exact `0`-byte `reducedMotion` freeze across `+600 s`, and warm GPU encode+submit `measureBudget` (`normalised = 0.5150 ms/frame`).
