# 2026-12-09 — Overhead Ringworld Arch Atmospheric & Optical Realism (`packages/render/src/arch-optics/`)

**Tool / Model:** Antigravity (`gemini-4-neon`)  
**Branch:** `antigravity/feat-render-arch-optics`

## What Changed

Built a strictly file-disjoint, auto-discovered additive pass `packages/render/src/arch-optics/` (`?flags=arch-optics`, `ARCH_OPTICS_PASS_ORDER = 262`, right after `SkyPass`/`HifiSkyPass` `260` and before `SkyDelightersPass` `265`, `scene-copy` `270`, and `atmosphere` `300`) that elevates the iconic overhead Ringworld Arch with zero extra render passes or textures and zero overlap with `packages/render/src/sky/` or `atmosphere-hifi/`:

1. **Sub-Solar Ocean Specular Glint Band (`arch-optics.wgsl`, `model.ts`):**
   - Evaluates a seamless circular `(cos(2π s), sin(2π s), u)` macro ocean-basin mask scaled by `ring.oceanFraction` and `ring.seed`, combined with exact arch cylinder inward normal `cylN`, live `lightSampleAtVec4x4(...)` sun vector, algebraic Fresnel, and dual-lobe specular glint (`h64 * h8 * 1.45 + h8 * h2 * 0.22`, zero `pow()`) with slow swell shimmer (frozen under `reducedMotion`).
2. **Twilight Terminator & Shadow-Square Edge Warmth (`arch-optics.wgsl`, `model.ts`):**
   - Evaluates `termBand = smoothstep(0.015, 0.22, hitLight.sunVisible) * (1 - smoothstep(0.32, 0.88, hitLight.sunVisible))` directly from live ring lighting, adding a rich copper-amber atmospheric scattering rim along every shadow-square and orbital terminator edge across the overhead arch (gated by `ring.atmosphere.density`).
3. **Planetary-Scale Weather & Cloud Swirl Bands (`arch-optics.wgsl`):**
   - Zero-alloc procedural domain-warped FBM on the cylinder `(cos, sin, u)` (zero `s = 0` wrap seam, zero textures): stretches zonal trade-wind cloud bands warped by Rossby planetary waves and slow cyclonic vortices drifting gently spinward (strictly frozen at `0`-pixel diff under `reducedMotion`), lit by direct sunlight plus copper terminator catch.
4. **Hardware Early-Z, `sharedColorPass` Coalescing & O'Neill Cylinder Fast-Skip (`pass.ts`):**
   - Uses `depthCompare: 'equal', depthWriteEnabled: false, depthReadOnly: true` against reversed-Z `0.0`, coalesces into `ctx.sharedColorPass`, and skips with `0` draw calls / `0` GPU uploads on closed O'Neill Cylinders (`ends === 'caps'`) and dry airless worlds.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS** (`14/14` checks incl. `wgsl`, `exports`, `content-manifest`)
- `biome check packages/render/src/arch-optics/`: **PASS** (`4` files, `0` issues)
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS** (`0` errors)
- `@arcward/render` Node Vitest `src/arch-optics/`: **1/1 file, 4/4 tests PASS** (`7 ms`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`chromium-isolated`) `src/arch-optics/pass.browser.test.ts`: **1/1 file, 1/1 test PASS (`468 ms`)** — `warm frame CPU = 0.100 ms` (`raw = 0.100 ms`), `fullTotal = 19,517`, shadow-square terminator warmth `termRGB = 9,632 / 5,388 / 2,020` (`R / B = 4.77x`), `reducedMotion` exact `0`-byte freeze across `24,900 s` (`animDiff > 20` when active), O'Neill `ends === 'caps'` `0` draws, early-Z occlusion `0` energy, `0` WebGPU validation errors.
