# 2026-12-09 — Volcanic Fumarole Steam Plumes & Geothermal Hot-Spring Vents (`?flags=geothermal-plumes`)

- **Agent / Model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-geothermal-plumes`
- **Scope:** 100% file-disjoint opt-in WebGPU render pass strictly inside `packages/render/src/geothermal-plumes/**` + this log file (zero edits to `packages/core`, `sea-traffic/`, `sky-flocks/`, `habitat-lights/`, `hero-landmarks/`, `models/`, `groundcover/`, `fauna/`, `water/`, or `pnpm-lock.yaml`).

## What Was Built

1. **Deterministic Highland & Volcanic Vent Placement (`packages/render/src/geothermal-plumes/placement.ts`):**
   - Auto-discovered strictly behind `export const flag = 'geothermal-plumes'` at `GEOTHERMAL_PLUMES_PASS_ORDER = PASS_ORDER.atmosphere + 4` (`304`, after `atmosphere` `300` & `valley-mist` `302`, before `waterfalls` `305` & `clouds` `310`).
   - Pure `0`-draw fast-skip gate (`geothermalPlumesSkipReason`): skips immediately with `0` draws on airless worlds (`atmosphere.density <= 0.02`) and wrecked worlds (`condition === 'wrecked'`).
   - Wrap-safe ring-seeded `768 m` vent grid (`floorMod` + `deltaAlong`, zero per-frame allocations via `createGeothermalPackScratch`, up to `320` buoyant rising steam puffs out to `4.0 km`, `< 16 KiB` GPU buffer), favoring rocky highland ridges & volcanic shoulders (`groundH > 3.5 m`, taller `58..96 m` columns above `80 m`), strictly excluding O'Neill Option B window strips via `isOneillWindowStrip` (`60 m` margin) and capping altitude inside closed cylinders (`<= 0.38 * R`).
   - Smooth continuous rising conveyor billows frozen cleanly to `plumeTimeS = 0` under `reducedMotion`.

2. **Single-Draw Backlit Mie Steam Shader & Coalesced Pass (`packages/render/src/geothermal-plumes/geothermal-plumes.wgsl`, `pass.ts`):**
   - **1 single instanced draw call** (`pass.draw(6, visible, 0, 0)`), zero vertex/index buffers, `shader-f16` packed varyings + `f32` fallback.
   - Standard soft alpha blending (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`), coalescing cleanly into any depth-attached `ctx.sharedColorPass` (both writable depth and `depthReadOnly: true`), with `{ depthReadOnly: true }` standalone fallback.
   - **ZERO scale shrinking** across `4.0 km` (outer `3.2..4.0 km` dissolves strictly via opacity); algebraic Henyey-Greenstein forward Mie scatter (`g = 0.58`, zero `pow()`, zero fragment derivatives) creating warm sunrise/sunset backlit golden rim glow, soft multi-lobe volumetric vapor breakup, and exact `0`-px `reducedMotion` freeze.

## Verification & Measurements

- **`node tools/check/src/cli.ts`:** PASS (`15/15` incl. `layers`, `imports`, `determinism`, `wgsl`, `perf-now`, `exports`, `ui-hygiene`, `content-manifest`).
- **`biome check packages/render/src/geothermal-plumes/`:** PASS (`4` files, `0` issues).
- **`tsc -p packages/render/tsconfig.json --noEmit`:** PASS (`0` errors).
- **`@arcward/render` Node Vitest `src/geothermal-plumes/pass.test.ts`:** **1/1 file, 4/4 tests PASS** (`CPU pack = 0.1282 ms` vs `< 0.25 ms`, zero underwater spawns, `s = 0` wrap invariance, `0` O'Neill Option B window-strip violations).
- **`@arcward/render` real Apple Metal 3 Chromium WebGPU `src/geothermal-plumes/pass.browser.test.ts`:** **1/1 file, 3/3 tests PASS (`181 ms`)**, **`0` GPU validation errors**:
  - Compiles both `f32` and `shader-f16` (`f16=true`) cleanly.
  - **`gpu.geothermal-plumes` (`1080p high`, `drawn=35`, `calls=1`, `n=16`):** **`p50 = 0.0258 ms`**, `p95 = 0.9998 ms` (**3.1× under `< 0.08 ms` Metal 3 budget**!).
  - Verified airless `0`-draw skip, highland `1`-draw coalesced backlit plumes, live buoyant rise & swirl vs exact `0`-px `reducedMotion` freeze across `+3.5 s`, reversed-Z foreground depth occlusion (`0` leaked pixels), and O'Neill Option B (`bands === 6`) rendering.
