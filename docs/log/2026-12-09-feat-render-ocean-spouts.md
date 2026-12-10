# 2026-12-09 — Deep-Ocean Surfacing Whale Flukes & Sunlit Blow-Spout Mist Plumes (`?flags=ocean-spouts`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-ocean-spouts`
- **Scope:** Strictly 6 brand-new files inside `packages/render/src/ocean-spouts/**` + this log file (zero edits to `packages/core`, other render passes, or `pnpm-lock.yaml`).

## What was built

Added a flag-gated, auto-discovered WebGPU deep-ocean living spectacle (`?flags=ocean-spouts`, order `288 = PASS_ORDER.water + 8`) rendering periodic surfacing whale flukes, tall backlit V-shaped blow-spout mist plumes, and expanding pale-turquoise splash rings across open deep waters:

1. **Deterministic Wrap-Safe Deep-Ocean Pod Scheduler & Per-Cell Cache (`packages/render/src/ocean-spouts/placement.ts`):**
   - Local wrap-safe `384 m` cell grid (`±5` cells = `~1,920 m` radius, seamless across `s = 0 / C` via `floorMod`/`wrapDeltaS`), injectable signed raw bathymetry `OceanSpoutsHeightSampler` (defaulting to `syntheticHeightRaw`, configurable via `setHeightSampler(...)`).
   - Warm-frame per-cell cache `(ring, seed, C, bands, ends, sampler, centerCellS, centerCellU)` performs `0` bathymetry probes when staying inside a `384 m` cell, with zero per-frame heap allocations (`OCEAN_SPOUTS_MAX_PODS = 32`, `OCEAN_SPOUTS_MAX_INSTANCES = 48`, `48 B` per instance).
   - Strictly selects deep ocean (`bedH <= -14.0 m`), excluding dry land, beaches, shallow reefs, and O'Neill Option B glass window strips (`isSpoutInOneillWindow` with `1.5%` margin).
   - Staggered `12–22 s` periodic surfacing cycles (`evaluatePodCyclePhase`, `42–56%` active breath window) so a handful of pods are actively spouting/fluking at any instant, emitting paired surface splash ring + upright spout/fluke instances per active pod (`8–18 m` blow spout, `12–24 m` splash ring).
   - Strict `0`-draw fast-skip gate (`oceanSpoutsSkipReason`): `'inactive'`, `'airless'` (`density <= 0.02`), `'wrecked'` (`condition === 'wrecked'`), `'dry-world'` (`oceanFraction <= 0.01`), `'high-altitude'` (`camH > 950 m` or `< -30 m`), and `'no-deep-water'`.
2. **Blow-Spout Mist, Surfacing Fluke & Splash-Ring Shader (`packages/render/src/ocean-spouts/ocean-spouts.wgsl`):**
   - Single instanced draw call (`draw(6, visible)`) combining upright cylindrical-billboard V-shaped sunlit white-mist blow spouts (`8–18 m`) + dark scalloped twin-lobe surfacing whale flukes (kind `0`) and horizontal water-surface (`h = 0.08 m`) expanding pale-turquoise concentric splash rings (kind `1`) using exact `CYLINDER_MATH_WGSL` (`cylinderCamRelPos`).
   - Algebraic Henyey-Greenstein forward Mie scatter (`g = 0.58`, zero `pow()`, zero fragment derivatives, all `smoothstep(lo < hi)`), premultiplied alpha blending, WCAG-calm alpha cap, `shader-f16` packed varyings (`enable f16;`) with automatic `f32` fallback, and exact `0`-px `prefers-reduced-motion` freeze (`OCEAN_SPOUTS_FROZEN_TIME_S = 26.5`).
3. **Coalesced Render Pass (`packages/render/src/ocean-spouts/pass.ts`):**
   - Auto-discovered at unused order `288` (`PASS_ORDER.water + 8`, cleanly between `iceberg-drift` `287` and `shore-glow` `290`).
   - Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport(pass, hifiCtx.targets?.internalWidth, hifiCtx.targets?.internalHeight, ctx.width, ctx.height)` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, never sampling writable depth, standalone `depthReadOnly: true` fallback).
   - Dirty-tracked uniform upload, stale async init guard, clean `destroy()`.
4. **Tests (`pass.test.ts` & `pass.browser.test.ts`):**
   - Node unit suite (`4/4` tests + `passes.test.ts` `2/2`): auto-discovery order `288`, WGSL invariants, fast-skips incl. `dry-world` & `high-altitude`, deep-ocean `<= -14 m` vs dry land/shallow reefs, periodic surfacing cycle helper, wrap-safety across `s = 0 / C`, O'Neill Option B exclusion, HiFi-TAA `640×360` coalesced viewport, warm cache `0`-probe hit, and Rule-9 CPU budget.
   - Real Apple Metal 3 Chromium WebGPU suite (`3/3` tests): coalesced sunlit whale spouts, flukes & splash rings (`lastCoalesced === true`, `1` draw), live cycle progression vs exact `0`-px `reducedMotion` freeze across `+15 s`, O'Neill Option B Window Strip `0` draws / `0` px vs Land Strip active, high-altitude `> 950 m` `0`-draw skip, reversed-Z foreground occlusion `0` leak, `shader-f16` & `f32` compilation, and `1080p high` `timestamp-query` GPU timing with SwiftShader guard (`0` GPU errors).

## Measurements & Verification

- `node tools/check/src/cli.ts`: **PASS (`15/15` checks)**
- `biome check packages/render/src/ocean-spouts/`: **PASS (`4` files, `0` errors, `0` warnings)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/ocean-spouts/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 6/6 PASS**
  - `[ocean-spouts] CPU warm pack: ms=0.0438 normalised=0.0073 (factor=6.00)` (budget `< 0.25 ms`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/ocean-spouts/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`249 ms`)**
  - `[ocean-spouts] gpu.ocean-spouts 1080p high (f16=true, sw=false, pods=14, drawn=28, calls=1): p50=0.0542 ms p95=0.0559 ms (n=16)` (`0` GPU validation errors, `0` leaked occlusion pixels, `0`-px `reducedMotion` freeze).
