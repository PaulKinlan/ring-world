# 2026-12-09 — High-Altitude Summit Snow-Spindrift Banners & Windblown Ice-Crystal Plumes (`?flags=alpine-spindrift`)

- **Agent:** Antigravity (`gemini-4-neon`, swarm worker `bank-lip`)
- **Branch:** `antigravity/feat-render-alpine-spindrift`
- **Scope:** Strictly inside brand-new `packages/render/src/alpine-spindrift/**` + this session log (zero edits to `packages/core`, `terrain/`, `clouds/`, `coastal-surf/`, `cloud-glory/`, `wind-ribbons/`, `rim-meteors/`, `axial-beams/`, `geothermal-plumes/`, or `pnpm-lock.yaml`).

## Summary

Added a self-contained, auto-discovered opt-in alpine meteorology pass (`?flags=alpine-spindrift`, `ALPINE_SPINDRIFT_PASS_ORDER = PASS_ORDER.atmosphere + 7 = 307`, cleanly between `waterfalls` `305` and `clouds` `310`):

1. **`packages/render/src/alpine-spindrift/placement.ts`** (zero GPU deps, zero per-frame heap allocations):
   - Climate-adapted snowline (`computeAlpineSnowlineM`: `~175 m` cooler stars -> `~260 m` yellow sun -> `~380 m` hotter stars; proportionally scaled on O'Neill cylinders) and wrap-safe `160 m` ridge-crest & summit probe grid (`±12` cells = `1,920 m` range) working with any pluggable world generator via injectable `AlpineHeightSampler` (defaulting to `syntheticHeightAt`, with `setHeightSampler(...)`).
   - Per-cell peak cache keyed by `(ring, seed, C, bands, snowlineM, sampler, centerCellS, centerCellU)` so warm frames perform zero `heightAt` probes; detects true exposed snowline peaks & sharp ridge lips (`laplacian > 1.8` or `maxDrop > 14.0`), deflecting Coriolis spinward wind gently down the leeward drop.
   - Strictly excludes O'Neill Option B window strips (`isSpindriftInOneillWindow` on both peak anchor AND downwind banner tip, `+1.5%` mullion margin); strict `0`-draw fast-skip on `vacuum` (`density <= 0.02`), `wrecked`, `no-peaks` (warm lowlands/oceans/flat plateaus), and `inactive`.
2. **`packages/render/src/alpine-spindrift/alpine-spindrift.wgsl` & `pass.ts`**:
   - Auto-detects `shader-f16` with `f32` fallback, applies `CYLINDER_MATH_WGSL` (`cylinderCamRelPos`) concave curvature, and coalesces directly into `ctx.sharedColorPass` when `shared?.hasDepth` using HiFi-TAA-safe `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, never sampling writable depth).
   - Single instanced `triangle-strip` draw (`draw(10, count)` = 4 curved leeward segments per peak banner, up to `48` summits): streaming powder wisps backlit by algebraic Henyey-Greenstein forward Mie scatter (`g = 0.62`, zero `pow()`, zero screen-space derivatives) shifting naturally from cool silver-blue shade (`B > R`) to diamond-white noon and warm rose-gold dawn/dusk alpenglow (`R > B`), with exact `0`-byte `reducedMotion` freeze.
3. **`packages/render/src/alpine-spindrift/{pass.test,pass.browser.test}.ts`**:
   - Node tests covering auto-discovery at `307`, climate snowline adaptation, seam-wrapped peak detection, probe cache hits, flat-plateau/lowland rejection, Option B window-strip exclusion, HiFi-TAA internal viewport coalescing, `shader-f16` composition, `0`-byte `reducedMotion` freeze, lifecycle cancellation, and WGSL audit.
   - Real Apple Metal 3 Chromium WebGPU test verifying warm rose-gold backlit alpenglow (`R > B`) vs cool silver-blue mountain shade (`B > R`), O'Neill Option B Window Strip 0 exact `0` draws / `0` RGB, reversed-Z occlusion (`0` leaked pixels), exact `0`-byte `reducedMotion` pixel freeze across `+60 s`, fast-skips, and `isSoftware`-guarded `1080p high` warm frame timing.

## Measurements & Verification

- `node tools/check/src/cli.ts`: PASS (`15/15` incl. `wgsl`, `layers`, `exports`, `perf-now`, `ui-hygiene`, `content-manifest`)
- `./node_modules/.bin/biome check packages/render/src/alpine-spindrift/`: PASS (`4` files, `0` issues)
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: PASS (`0` errors)
- `@arcward/render` Node Vitest (`src/alpine-spindrift/pass.test.ts`, `src/frame/passes.test.ts`): PASS (`2/2` files, `5/5` tests)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/alpine-spindrift/pass.browser.test.ts`):
  - **1/1 PASS (`261 ms`)**, `0` GPU validation errors
  - Backlit alpenglow (`R > B`) & shaded alpine snow (`B > R`) verified; Option B Window Strip 0: **`0` draws / `0` RGB**; Reversed-Z occlusion: **`0` RGB**; `reducedMotion` `+60 s` diff: **`0` bytes**
  - `1080p high` warm `Renderer.frame()` CPU: `0.115 ms` (`f16 = true`, `banners = 48`, `cacheHit = true`, `software = false`, `isSoftware`-guarded)
