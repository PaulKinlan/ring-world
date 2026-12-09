# 2026-12-09 — O'Neill Cylinder Window-Strip Mirror Sunbeams & Zero-G Axial Atmospheric Light Curtains (`?flags=axial-beams`)

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-axial-beams`
- **Flag:** `?flags=axial-beams` (default OFF; zero impact on default frames)
- **Owned files:** `packages/render/src/axial-beams/**` + this log file (100% file-disjoint; zero edits to `packages/core`, `terrain/`, `horizon-skirt/`, `sky/`, `sun-shafts/`, `water/`, `trees/`, `groundcover/`, or `pnpm-lock.yaml`).

## What was built

Added a self-contained, auto-discovered fullscreen volumetric pass (`AxialBeamsPass`, `order = 345 = PASS_ORDER.clouds + 35`, strictly after `SunShaftsPass` 343 & `CloudGloryPass` 344 and before `CraftSlipstreamPass` 346):

1. **Strict `0`-Draw Fast-Skip Gates & Left-Handed Arcward Camera Basis (`model.ts`):**
   - Returns `active: false` (`0` GPU draws) on open Ringworlds (`ends !== 'caps'`), airless cylinders (`atmosphere.density <= 0.02`), `wrecked` worlds, night (`daylight <= 0.05`), or disabled overrides (`strength <= 1e-4`).
   - Packs exact left-handed Arcward camera basis matching `packages/render/src/frame/camera.ts` verbatim (`camRight = (-sin(yaw), cos(yaw), 0)` -> `(0, 1, 0)` at `yaw = 0`), dimensionless cylinder geometry (`makeSkyCameraSetup` with `clampSkyBasinHeightM`), and `128 B` zero-allocation uniform buffer.
2. **Dual-Mode Volumetric Cylinder Integration with `shader-f16` + `f32` Fallback (`axial-beams.wgsl`, `pass.ts`):**
   - Automatically enables `shader-f16` (`enable f16;`) on Metal 3 / f16 devices with seamless `f32` fallback.
   - Coalesces cleanly into both depthless and `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` (falling back to a standalone color-only pass when `sharedColorPass` attaches writable depth so writable depth is never sampled!).
   - Integrates 10 IGN-jittered samples strictly in front of foreground geometry (`textureLoad(depthTex, px, 0)` reversed-Z unprojection bounded by analytic cylinder hull & end-cap ray exit `abCylinderMaxT`), zero `pow()`, zero fragment derivatives, WCAG-calm `0.28` HDR additive cap, and exact `0`-byte `reducedMotion` freeze.
   - **Option B Banded O'Neill Cylinders (`bands >= 2`, e.g. Island Three Banded `bandPairs = 3`):** diagonal volumetric light curtains pouring inward from the 3 transparent `60°` glass window strips (lit by the 45° external solar mirrors) across the cylinder interior + delicate zero-G atmospheric mist core along the central spin axis (`rho -> 0`).
   - **Option A Continuous O'Neill Cylinders (`ends === 'caps'`, `bands <= 1`, e.g. Rama / Island Three):** warm central axial solar-tube glow & delicate zero-G mist filament along the spin axis (`rho -> 0`).

## Verification & Measurements

- **Biome check:** `pnpm exec biome check packages/render/src/axial-beams/` — 5 files checked, 0 issues.
- **Typecheck:** `pnpm --filter @arcward/render exec tsc --noEmit` — 0 errors.
- **Repo static checks:** `node tools/check/src/cli.ts` — 15/15 PASS.
- **Node unit tests:** `pnpm --filter @arcward/render exec vitest run --project node src/axial-beams/pass.test.ts src/frame/passes.test.ts` — **2/2 files, 7/7 tests PASS** (`packAxialBeamsInto = 1,061 ns/frame` vs `< 0.05 ms` budget).
- **Real Apple Metal 3 Chromium WebGPU tests:** `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/axial-beams/pass.browser.test.ts` — **1/1 file, 2/2 tests PASS (`179 ms`)**:
  - Option B Banded renders distinct diagonal window light curtains + zero-G axial mist (`total > 200`, `lit > 100`, `lastMode === 'option-b'`).
  - Option A Continuous renders distinct warm central axial solar-tube filament (`total > 150`, `lastMode === 'option-a'`, `maxByteDiff(A, B) > 2`).
  - `reducedMotion = true` freezes frames across `+60 s` to exact `0`-byte diff.
  - Open Ringworld, vacuum, and night fast-skip with strict `0` draws and `0` pixels.
  - Foreground depth occlusion (`depth = 0.5`) yields exact `0`-pixel leak.
  - `1080p high` warm encode CPU `p50 = 0.0250 ms` (`f16=true`, `sw=false` — 3.2× under `< 0.08 ms` real Metal 3 budget), `0` GPU validation errors.
