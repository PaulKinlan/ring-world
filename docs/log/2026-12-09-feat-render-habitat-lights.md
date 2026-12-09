# 2026-12-09 — Nocturnal Settlement Clusters, Coastal Harbor Lights & Ridgeway Lanterns (`?flags=habitat-lights`)

- **Agent / Model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-habitat-lights`
- **Scope:** 100% file-disjoint opt-in WebGPU render pass strictly inside `packages/render/src/habitat-lights/**` + this log file (zero edits to `packages/core`, `hero-landmarks/`, `models/`, `groundcover/`, `fauna/`, `shore-glow/`, `sun-shafts/`, `thermal-plumes/`, `arch-optics/`, `water/`, `waterfalls/`, or `pnpm-lock.yaml`).

## What Was Built

1. **Deterministic Placement & Strict O'Neill Option B Window-Strip Exclusion (`packages/render/src/habitat-lights/placement.ts`):**
   - Auto-discovered strictly behind `export const flag = 'habitat-lights'` at `HABITAT_LIGHTS_PASS_ORDER = PASS_ORDER.water + 12` (`292`, after `water` `280` & `shore-glow` `290`, before `atmosphere` `300`, so lights receive aerial perspective haze).
   - Pure `0`-draw fast-skip gate (`habitatLightsSkipReason`): skips immediately with `0` draws during daylight (`sunVis > 0.35`), on airless worlds (`atmosphere.density <= 0.01`), on wrecked worlds (`condition === 'wrecked'`), and on dry barren rocks (`oceanFraction <= 0.005 && density < 0.08`).
   - Wrap-safe ring-seeded `896 m` cluster grid (`floorMod` + `deltaAlong`, zero per-frame heap allocations via `createHabitatLightsPackScratch`, up to `512` instanced lamps out to `8.0 km`, `< 24 KiB` GPU buffer VRAM) scattering warm amber/sodium/gold (`R > G > B`) **Coastal Harbor Clusters** (`10..16` lamps), **Valley/Basin Towns** (`9..16` lamps), and **Ridgeway Trail Lanterns** (`4..7` lamps).
   - Calls `isOneillWindowStrip(ring, sNorm)` from `../sky/oneill.ts` on both cluster centers (`95 m` margin) and every individual lamp (`16 m` margin), guaranteeing zero lights ever spawn on O'Neill Option B window strips (`ends === 'caps' && bands >= 2`).

2. **Coalesced Additive Point-Sprite Shader & Pass (`packages/render/src/habitat-lights/habitat-lights.wgsl`, `pass.ts`):**
   - Single instanced draw call (`pass.draw(6, visible)`) with zero vertex/index buffers and `shader-f16` packed varyings (`f32` fallback).
   - Additive HDR blending with `depthWriteEnabled: false` and reversed-Z `depthCompare: 'greater-equal'`, coalescing directly into `ctx.sharedColorPass` whether depth is writable or `depthReadOnly: true` (and using `{ depthReadOnly: true }` in standalone fallback so depth memory is never dirtied).
   - Dual-lobe incandescent core + soft warm atmospheric halo (zero `pow()` calls), physical projection with a crisp pinpoint floor (`2.8 px`) and smooth `6.5..8.0 km` intensity fade (zero shrinking/popping), and calm `0.20..0.31 Hz` atmospheric twinkle frozen cleanly to exact `0`-px delta when `setReducedMotion(true)`.
   - Evaluates local `sunVisible` zero-allocation via `lightAtInto` (`@arcward/light`), lighting up smoothly during dusk, night, and shadow-square totality.

## Verification & Measurements

- **`node tools/check/src/cli.ts`:** PASS (`14/14` incl. `layers`, `imports`, `determinism`, `wgsl`, `perf-now`, `exports`, `content-manifest`).
- **`biome check packages/render/src/habitat-lights/`:** PASS (`4` files, `0` issues).
- **`tsc -p packages/render/tsconfig.json --noEmit`:** PASS (`0` errors).
- **`@arcward/render` Node Vitest `src/habitat-lights/pass.test.ts`:** **1/1 file, 5/5 tests PASS** (`CPU pack = 0.1357 ms`, real budget `< 0.25 ms`; verified daylight/airless/barren/wrecked `0`-draw skips, `s = 0` wrap invariance, `R > G > B` on 100% of packed lamps, and `0` Option B window-strip violations across full Island Three circumference).
- **`@arcward/render` real Apple Metal 3 Chromium WebGPU `src/habitat-lights/pass.browser.test.ts`:** **1/1 file, 3/3 tests PASS**, **`0` GPU validation errors**:
  - Compiles both `f32` and `shader-f16` (`f16=true`) cleanly.
  - **`gpu.habitat-lights` (`1080p high`, `drawn=209`, `calls=1`, `n=16`):** **`p50 = 0.0395 ms`**, `p95 = 0.5459 ms` (**3.8× under `< 0.15 ms` Metal 3 budget**!).
  - Verified daylight `0`-draw skip, night warm amber clusters (`R > G > B`) coalesced into `sharedColorPass`, reversed-Z foreground depth occlusion (`0` leaked pixels), exact `0`-px `reducedMotion` freeze across `+2.27 s`, and O'Neill Option B (`bands === 6`) rendering.
