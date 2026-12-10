# 2026-12-10 — M6 Orbital Relay Constellation, High-Orbit Traffic Lanes & Solar-Mirror Glints (`?flags=orbital-relays`)

**Agent:** `[antigravity gemini-4-neon]`
**Branch:** `antigravity/feat-render-orbital-relays`
**Refs:** `#1394`, `#2219`, `docs/design/29-leaving-the-ring.md`

## What I Built
Completes the M6 orbital sky quartet (`system-space`, `builders-gate`, `rim-launch-plumes`, `orbital-relays`) strictly inside `packages/render/src/orbital-relays/**` (`?flags=orbital-relays`, auto-discovered at unused pass order `333 = PASS_ORDER.clouds + 23`, strictly after `EclipseCoronaPass` `331` and before `SystemSpacePass` `335`):

- **`types.ts` & `model.ts`:**
  - `resolveOrbitalRelaysHabitatMode(ring)` normalizing `open-ring`, `oneill-option-a`, and `oneill-option-b` (even `6` & odd `3` bands via `windowBandPairCount`).
  - Dual-habitat corridor orientation: spinward equatorial plane on open Ringworlds (solar-collector relay satellites, high-orbit traffic lanes, and geostationary comms relays) and external station-keeping mirror-maintenance drone tracks along the cylinder axis on O'Neill Cylinders.
  - Analytic `O(1)` O'Neill Option B barrel Window Strip mask (`orbitalRelaysWindowMask`), unmasked cleanly above `0.65 * R` orbital exterior space.
  - Zero-draw fast skips for wrecked, underground (`h < -2 m`), disabled, and zero-viewport frames; zero per-frame heap allocations (`createOrbitalRelaysScratch()`, `createOrbitalRelaysPackResult()`); exact `0`-byte `reducedMotion` freeze (`animTimeS = 0`).
- **`orbital-relays.wgsl` & `pass.ts`:**
  - Dual `shader-f16` (`or_f`/`or_vec3`) + `f32` fallback, power-free math (zero `pow()`, zero derivatives), strictly ordered `smoothstep(lo < hi)`, WCAG-calm HDR ceiling (`<= 0.50`, pulse `<= 0.16 Hz`).
  - Three fast early-outs (elevation band, orbital lane corridor `|laneY| > 0.36`, and Option B barrel window mask) strictly **before** `textureLoad(depthTex)`, followed by reversed-Z open-sky depth occlusion (`sceneDepth > 1e-6`).
  - Coalesces into `ctx.sharedColorPass`, pairs standalone `beginRenderPass` with `applySharedColorViewport(rp, w, h)` inside nested `try / finally` (`#colorAttachment.view` cleared on encode & `destroy()`), zero raw `performance.now()` in `encode()` (`17/17` `tools/check` clean).

## Verification & Measurements (Real Apple Metal 3 Hardware GPU)
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `pr-quality-guards`)
- `biome check packages/render/src/orbital-relays/`: **0 issues** (`5` files)
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/orbital-relays/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 8/8 PASS** (`packOrbitalRelaysInto normalised = 0.03742 ms/frame`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/orbital-relays/pass.browser.test.ts`): **1/1 file, 1/1 PASS (`247 ms`, `0` GPU validation errors, `f16 = true`)** — open-sky constellation glints (`litPixels > 80`), orbital motion across `+35 s` (`diffPixels > 40`), reversed-Z foreground occlusion (`0` lit pixels), exact `0`-byte `reducedMotion` freeze across `+600 s`, O'Neill Option B barrel Land Strip (`0` lit pixels) vs Glass Window Strip (`> 200` lit pixels), and `isSoftwareWebGpuAdapter`-guarded GPU encode+submit `measureBudget` (`normalised = 0.6150 ms/frame, sw=false`).
