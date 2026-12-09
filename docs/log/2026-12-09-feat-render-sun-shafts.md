# 2026-12-09 — Dawn/Dusk Crepuscular Valley Sun-Shafts (`packages/render/src/sun-shafts/`)

**Tool / Model:** Antigravity (`gemini-4-neon`)  
**Branch:** `antigravity/feat-render-sun-shafts`

## What Changed

Built a 100% file-disjoint, auto-discovered opt-in pass `packages/render/src/sun-shafts/` (`?flags=sun-shafts`, `SUN_SHAFTS_PASS_ORDER = 343`, right after `arch-sunbeams` `342` and before `avatars` `349` / `resolve` `350`) that renders soft volumetric golden-hour crepuscular light shafts streaming past mountain silhouettes, cliffs, tree crowns, and O'Neill Cylinder window mullions with zero extra geometry or extra scene textures:

1. **12-Sample IGN-Jittered Radial Reversed-Z Depth Occlusion (`sun-shafts.wgsl`):**
   - Fullscreen additive draw (`draw(3)`) sampling `depthTex` along 12 exponentially decaying (`decay = 0.89`) IGN-jittered radial steps toward the projected screen-space sun position (`d <= 1e-5` passes sunlight; `d > 1e-5` occludes behind ridges, trees, or mullions).
   - Algebraic Henyey-Greenstein forward Mie phase (`g = 0.72`, zero `pow()`), early-out before any depth taps when `dot(viewDir, sunDir) <= 0.15`, smooth viewport-border vignette fade (`0..0.08`), WCAG-calm per-pixel radiance cap (`0.55`), and spatial-only static IGN when `reducedMotion` is enabled (`0`-byte exact frame diff).
2. **Strict `0`-Draw Fast-Skip Gating & `sharedColorPass` Coalescing (`model.ts`, `pass.ts`):**
   - Zero draws and zero GPU uploads on airless worlds (`density <= 0.02`), deep night (`sunVisible <= 0.05`), below-horizon (`sunDir.z <= 0.005`), high noon (`sunDir.z > 0.55`), behind-camera (`dotFwd <= 0.12`), or far off-screen sun positions.
   - Peaks across golden dawn/dusk (`sunDir.z ∈ [0.02, 0.35]`) with a warm amber-gold atmospheric scattering tint that deepens gently toward copper at very low elevations.
   - Coalesces cleanly into both color-only and read-only-depth `ctx.sharedColorPass` via `createSharedColorPipelines` / `resolveSharedColorPipeline` with zero per-frame heap allocations.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS** (`14/14` checks incl. `wgsl`, `exports`, `content-manifest`)
- `biome check packages/render/src/sun-shafts/`: **PASS** (`4` files, `0` issues)
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS** (`0` errors)
- `@arcward/render` Node Vitest `src/sun-shafts/`: **1/1 file, 3/3 tests PASS** (`7 ms`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`chromium-isolated`) `src/sun-shafts/pass.browser.test.ts`: **1/1 file, 1/1 test PASS (`311 ms`)** — **`1080p` (`1920×1080`) warm frame CPU = `0.052 ms` (`raw = 0.052 ms`)** vs `< 0.25 ms` budget (`4.8×` headroom), golden ridge silhouette `ridgeRGB = 981,731 / 691,385 / 352,915` (`R > G > B`), solid opaque wall `0` energy, behind-camera `0` draws & `0` energy, `reducedMotion` exact `0`-byte freeze, `0` WebGPU validation errors.
