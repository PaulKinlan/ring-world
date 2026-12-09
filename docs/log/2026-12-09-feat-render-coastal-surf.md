# 2026-12-09 — Procedural Shoreline Breaking Surf & Sunlit Sea-Spray Mist (`?flags=coastal-surf`)

- **Agent:** Antigravity (`gemini-4-neon`, swarm worker `bank-lip`)
- **Branch:** `antigravity/feat-render-coastal-surf`
- **Scope:** Strictly inside brand-new `packages/render/src/coastal-surf/**` + this session log (zero edits to `water/`, `shore-glow/`, `terrain/`, `horizon-skirt/`, `trees/`, `groundcover/`, `cloud-glory/`, `packages/core`, or `pnpm-lock.yaml`).

## Summary

Added a self-contained, auto-discovered opt-in coastal hydrodynamics pass (`?flags=coastal-surf`, `COASTAL_SURF_PASS_ORDER = PASS_ORDER.water + 4 = 284`, right after `WaterPass` `280` and before `sea-traffic` `286`, `shore-glow` `290`, and `atmosphere` `300`):

1. **`packages/render/src/coastal-surf/placement.ts`** (zero GPU deps, zero per-frame heap allocations):
   - Dynamic wrap-safe `48 m` shoreline probe grid (`±15` cells = `720 m` range) working across any pluggable world generator via injectable `CoastalHeightSampler` (defaulting to `syntheticHeightAt`, with `setHeightSampler(...)` for live worldgen `heightAt`).
   - Caches detected shoreline anchors by `(ring, seed, circumferenceM, bands, sampler, centerCellS, centerCellU)` so warm frames perform zero `heightAt` evaluations and only re-project anchors via wrap-safe `wrapDeltaS` across `s = 0 / C`.
   - Sub-cell Newton interpolation along the onshore slope gradient places ribbons right on the `h = 0` waterline; gentle beaches produce broader rolling swash (`~25 m`) while steep fjord/cliff shorelines produce tighter surf and taller sunlit sea-spray plumes (`~10.7 m`).
   - Strictly excludes O'Neill Option B window strips (`windowBandPairCount(ring) > 0` via `isOneillWindowStrip` + `1.5%` mullion margin) so zero surf ribbons or mist ever float over transparent glazing.
   - Strict `0`-draw fast-skips for `vacuum` (`density <= 0.02`), `wrecked`, `dry-world` (`oceanFraction <= 0.01`), `high-altitude` (`camH > 950 m`), `no-coastline` (dry inland / deep open ocean), and `inactive`.
2. **`packages/render/src/coastal-surf/coastal-surf.wgsl` & `pass.ts`**:
   - Auto-detects `shader-f16` with `f32` fallback, uses `CYLINDER_MATH_WGSL` (`cylinderCamRelPos`) for exact concave Ringworld / O'Neill curvature, and coalesces directly into `ctx.sharedColorPass` when `shared?.hasDepth` is true (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, never sampling writable depth, zero extra render passes or textures).
   - Single instanced `triangle-strip` draw (`<= 192` instances = up to `96` shoreline anchors × 2 primitives): curling shoreward whitewater surf bands with dual-phase rollers & lacy cellular foam reticulation + onshore rising sunlit sea-spray mist tinted by sun/twilight/archlight (`zero pow()`, `zero screen-space derivatives`, exact `0`-byte `reducedMotion` freeze).
3. **`packages/render/src/coastal-surf/{pass.test,pass.browser.test}.ts`**:
   - Node tests covering auto-discovery, gentle beach vs steep fjord adaptation, `s = C - 10` seam wrapping, probe cache hits, Option B window-strip exclusion (`bands = 6`), all `0`-draw skips, `sharedColorPass` coalescing, `shader-f16` composition, `0`-byte `reducedMotion` freeze, lifecycle cancellation, and WGSL audit.
   - Real Apple Metal 3 Chromium WebGPU test verifying live breaking surf & mist rendering, Option B Window Strip 0 exact `0`-pixel proof vs Land Strip 0 active surf, reversed-Z near occlusion (`0` leaked pixels), exact `0`-byte `reducedMotion` freeze across `+60 s`, fast-skips, and `isSoftware`-guarded `1080p high` warm frame timing.

## Measurements & Verification

- `node tools/check/src/cli.ts`: PASS (`15/15` incl. `wgsl`, `layers`, `exports`, `perf-now`, `ui-hygiene`, `content-manifest`)
- `./node_modules/.bin/biome check packages/render/src/coastal-surf/`: PASS (`4` files, `0` issues)
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: PASS (`0` errors)
- `@arcward/render` Node Vitest (`src/coastal-surf/pass.test.ts`, `src/frame/passes.test.ts`): PASS (`2/2` files, `5/5` tests)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/coastal-surf/pass.browser.test.ts`):
  - **1/1 PASS (`225 ms`)**, `0` GPU validation errors
  - **`1080p high` warm frame CPU:** **`0.080 ms`** (`< 0.15 ms` budget; `f16 = true`, `instances = 124`, `cacheHit = true`, `software = false`)
  - O'Neill Option B Window Strip 0: **`0` draws / `0` RGB**; Reversed-Z occlusion: **`0` RGB**; `reducedMotion` `+60 s` diff: **`0` bytes**
