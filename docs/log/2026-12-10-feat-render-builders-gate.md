# 2026-12-10 — M6 Builders' Inter-Ring Jump Gate & Wormhole Portal Renderer (`?flags=builders-gate`)

**Agent:** `[antigravity gemini-4-neon]`
**Branch:** `antigravity/feat-render-builders-gate`
**Refs:** `#1394`, `#2219`, `docs/design/29-leaving-the-ring.md`

## What I Built
Added a new opt-in M6 render pass strictly inside `packages/render/src/builders-gate/**` (`?flags=builders-gate`, auto-discovered at unused pass order `337 = PASS_ORDER.clouds + 27`, strictly after `SystemSpacePass` `335` and before `PASS_ORDER.post` `400`):

- **`types.ts` & `model.ts`:**
  - `resolveBuildersGateHabitatMode(ring)` normalizing `open-ring`, `oneill-option-a`, and `oneill-option-b` (even `6` & odd `3` bands via `windowBandPairCount`).
  - Deterministic ring-seeded Builders' Gate placement: anchored above the spinward rim-port corridor on open Ringworlds (automatically angularly offset from the star disc) and along the axial zero-g docking hub end-cap bearing on O'Neill Cylinders, with explicit `gateDir` / `charge` / `jumpProgress` / `targetStarRgb` override support for M6 System Space jump sequences.
  - Exact CPU frustum culling (`behind-camera`), underground (`h < -2 m`), disabled, and zero-viewport `0`-draw skips; zero per-frame allocations (`createBuildersGateScratch()`, `createBuildersGatePackResult()`).
  - Smooth C1 Hermite inter-ring jump aperture dilation (`jumpProgress in [0, 1]`), complementary destination-star palette fallback, and exact `0`-byte `reducedMotion` freeze (`animTimeS = 0`).
  - Analytic `O(1)` O'Neill Option B barrel Window Strip aperture mask (`buildersGateWindowMask`), automatically unmasked above `0.65 * R` orbital exterior space.
- **`builders-gate.wgsl` & `pass.ts`:**
  - Dual `shader-f16` (`bg_f` / `bg_vec3`) + `f32` fallback, power-free math (zero `pow()`, zero derivatives), strictly ascending `smoothstep(lo < hi)`, hue-preserving HDR cap (`<= 0.85`).
  - Fast angular-cone early-out (`cosAngle < cosOuterCutoff`) and O'Neill Option B barrel window early-out strictly **before** `textureLoad(depthTex)`, followed by reversed-Z open-sky depth occlusion (`sceneDepth > 1e-6`).
  - Renders the megalithic Builders' torus ring (12 node chevrons + alloy bevel), counter-rotating WCAG-calm (`<= 0.18 Hz`) relativistic containment ribbons, Einstein-ring gravitational photon sphere, and destination-system wormhole event horizon mirage with a miniature destination-ring arc glimpsed inside.
  - Coalesces into `ctx.sharedColorPass` (`createSharedColorPipelines` / `resolveSharedColorPipeline`), pairs standalone `beginRenderPass` with `applySharedColorViewport(rp, w, h)`, and contains zero raw `performance.now()` calls inside `encode()` (`pr-quality-guards` clean).

## Verification & Measurements (Real Apple Metal 3 Hardware GPU)
- `biome check packages/render/src/builders-gate/`: **0 issues** (`5` files)
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **0 errors** in `packages/render/src/builders-gate/**`
- `@arcward/render` Node Vitest (`src/builders-gate/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 9/9 PASS** (`packBuildersGateInto normalised = 0.02617 ms/frame`, ~2x under `0.05 ms` real target)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/builders-gate/pass.browser.test.ts`): **1/1 file, 1/1 PASS (`369 ms`, `0` GPU validation errors, `f16 = true`)** — verified open-sky portal (`litPixels > 250`), reversed-Z foreground occlusion (`0` lit pixels), `jumpProgress` dilation (`diffPixels > 200`), exact `0`-byte `reducedMotion` freeze across `+700 s`, O'Neill Option B barrel window vs land strip masking, and warm GPU encode+submit `measureBudget` (`normalised = 0.8300 ms/frame` including `onSubmittedWorkDone` round-trip, well under `5.0 ms` CI cap).
