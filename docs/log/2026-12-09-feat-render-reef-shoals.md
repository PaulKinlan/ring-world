# 2026-12-09 — Coastal Shallow-Lagoon Fish Shoals & Gliding Manta Silhouettes (`?flags=reef-shoals`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-reef-shoals`
- **Scope:** Strictly 6 brand-new files inside `packages/render/src/reef-shoals/**` + this log file (zero edits to `packages/core`, other render passes, or `pnpm-lock.yaml`).

## What was built

Added a flag-gated, auto-discovered WebGPU living-world coastal pass (`?flags=reef-shoals`, order `285 = PASS_ORDER.water + 5`) rendering gently undulating subsurface fish shoals and gliding manta ray silhouettes beneath clear shallow coastal lagoons & coral reefs:

1. **Deterministic Wrap-Safe Shallow-Shelf Placement & Per-Cell Cache (`packages/render/src/reef-shoals/placement.ts`):**
   - Local wrap-safe `36 m` cell grid (`±6` cells = `~216 m` radius, seamless across `s = 0 / C` via `floorMod` / `wrapDeltaS`) using signed raw bathymetry via injectable `ReefHeightSampler` (defaulting to `syntheticHeightRaw`, configurable via `setHeightSampler(...)`).
   - Strictly selects shallow reef shelves (`bedH ∈ [-16.0 m, -1.2 m]`), excluding dry land, wet beaches, deep ocean, and O'Neill Option B transparent glass window strips (`isReefInOneillWindow` with `1.5%` mullion margin).
   - Warm-frame per-cell cache `(ring, seed, C, bands, ends, sampler, centerCellS, centerCellU)` performs `0` bathymetry probes when staying inside a `36 m` cell, with zero per-frame heap allocations (`REEF_SHOALS_MAX_INSTANCES = 128`, `48 B` per instance).
   - Strict `0`-draw fast-skip gate (`reefShoalsSkipReason`): `'inactive'`, `'airless'` (`density <= 0.02`), `'wrecked'` (`condition === 'wrecked'`), `'high-altitude'` (`camH > 350 m` or `< -30 m`), and `'no-shallows'`.
   - Places shoals (`68%`) and gliding manta rays (`32%`) at subsurface elevation `swimDepthM ∈ [-2.5 m, -0.38 m]` strictly above the seabed (`>= bedH + 0.35 m`).
2. **Subsurface Shoal & Manta Shader (`packages/render/src/reef-shoals/reef-shoals.wgsl`):**
   - Single instanced draw call (`draw(6, visible)`) of horizontal subsurface quads oriented along live elliptical patrol velocity tangents using exact `CYLINDER_MATH_WGSL` (`cylinderCamRelPos`).
   - Procedural gliding manta silhouettes (swept diamond pectoral wings with traveling undulation wave, cephalic feeding lobes, swaying whip tail, deep indigo-slate body with subtle sunlit turquoise shoulder markings) and 7-fish undulating V-formation shoals with sunlit silver-turquoise turning glints.
   - Premultiplied alpha blending (`one`, `one-minus-src-alpha`), `shader-f16` packed varyings (`enable f16;`) with automatic `f32` fallback, zero `pow()`, zero fragment derivatives, all `smoothstep(lo < hi)`, and exact `0`-px `prefers-reduced-motion` freeze (`REEF_SHOALS_FROZEN_TIME_S = 22.4`).
3. **Coalesced Render Pass (`packages/render/src/reef-shoals/pass.ts`):**
   - Auto-discovered at unused order `285` (`PASS_ORDER.water + 5`, cleanly between `coastal-surf` `284` and `sea-traffic` `286`).
   - Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport(pass, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, never sampling writable depth, standalone `depthReadOnly: true` fallback).
   - Dirty-tracked uniform upload, stale async init guard, clean `destroy()`.
4. **Tests (`pass.test.ts` & `pass.browser.test.ts`):**
   - Node unit suite (`4/4` tests + `passes.test.ts` `2/2`): auto-discovery, WGSL invariants, fast-skips, shallow-shelf `[-16, -1.2 m]` vs dry land/deep ocean, wrap-safety across `s = 0 / C`, O'Neill Option B exclusion, HiFi-TAA `640×360` dynamic-resolution coalesced viewport, warm cache `0`-probe hit, and Rule-9 CPU budget.
   - Real Apple Metal 3 Chromium WebGPU suite (`3/3` tests): coalesced subsurface shoals & mantas (`lastCoalesced === true`, `1` draw), live swimming progression vs exact `0`-px `reducedMotion` freeze across `+15 s`, O'Neill Option B Window Strip `0` draws / `0` px vs Land Strip active, high-altitude `> 350 m` `0`-draw skip, reversed-Z foreground occlusion `0` leak, `shader-f16` & `f32` compilation, and `1080p high` `timestamp-query` GPU timing with SwiftShader guard (`0` GPU errors).

## Measurements & Verification

- `node tools/check/src/cli.ts`: **PASS (`15/15` checks)**
- `biome check packages/render/src/reef-shoals/`: **PASS (`4` files, `0` errors, `0` warnings)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/reef-shoals/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 6/6 PASS**
  - `[reef-shoals] CPU warm pack: ms=0.0127 normalised=0.0127 (factor=1.00)` (budget `< 0.25 ms`, `19.7×` headroom)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/reef-shoals/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`269 ms`)**
  - `[reef-shoals] gpu.reef-shoals 1080p high (f16=true, sw=false, drawn=124, calls=1): p50=0.0424 ms p95=0.2904 ms (n=16)` (budget `< 0.05 ms` p50, `0` GPU validation errors, `0` leaked occlusion pixels, `0`-px `reducedMotion` freeze).
