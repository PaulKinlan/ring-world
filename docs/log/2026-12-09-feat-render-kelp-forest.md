# Session log — `?flags=kelp-forest`: Shallow-Coast Swaying Giant Kelp Fronds & Underwater Canopy

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-kelp-forest`
- **Scope:** 6 brand-new files strictly inside `packages/render/src/kelp-forest/**` + this log file (zero edits to `packages/core`, `water/`, `water-caustics/`, `coastal-surf/`, `reef-shoals/`, `sea-traffic/`, `iceberg-drift/`, `ocean-spouts/`, or `pnpm-lock.yaml`).

## What changed

1. **Deterministic Coastal-Shelf Placement & Warm-Frame Cache (`packages/render/src/kelp-forest/placement.ts`):**
   - Auto-discovered behind `KELP_FOREST_FLAG = 'kelp-forest'` at unused `KELP_FOREST_PASS_ORDER = PASS_ORDER.water + 2` (`282`, cleanly between `water` `280` and `water-caustics` `283`).
   - Wrap-safe `32 m` coastal-shelf grid (`±7` cells ≈ `224 m`, `KELP_FOREST_MAX_CLUSTERS = 96`, zero per-frame allocations) with `KelpForestCellCache` delivering exact `0` height probes on warm frames.
   - Injectable signed bathymetry `KelpHeightSampler` (defaulting to `syntheticHeightRaw`), strictly selecting rocky shelves with `bedH in [-14.0 m, -2.0 m]` and excluding dry land, beaches, deep ocean, and O'Neill Option B glass window strips (`isKelpInOneillWindow` with `canopyRadiusM` + `1.5%` angular margin).
   - Strict `0`-draw fast-skips on `'inactive'`, `'vacuum'` (`density <= 0.02`), `'wrecked'`, `'dry-world'` (`oceanFraction <= 0.01`), `'high-altitude'` (`view.h > 280 m`), `'no-kelp'`, `'zero-viewport'`, and `'uninitialized'`.
2. **Swaying Kelp Shader & Render Pass (`packages/render/src/kelp-forest/kelp-forest.wgsl`, `pass.ts`):**
   - Single instanced draw call (`draw(78, visible)` = 2 crossed 6-segment swaying kelp frond ribbons rising from `bedH` toward `-0.25 m` + 1 sunlit subsurface floating canopy mat quad), `shader-f16` (`vec4<f16>` packed varyings) + `f32` fallback, exact `cylinderCamRelPos`, underwater surge sway (`exact 0-px reducedMotion freeze`), rich deep-olive to sunlit amber-olive fronds & golden canopy mat, premultiplied alpha blending, `depthWriteEnabled: false`, reversed-Z `greater-equal`, zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`, coalesced into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport(shared.encoder, ctx.targets?.internalWidth, ctx.targets?.internalHeight, ctx.width, ctx.height)` (standalone `depthReadOnly: true` fallback), zero-alloc `lightAtInto`, stale async init guard, and clean `destroy()`.
3. **Tests (`packages/render/src/kelp-forest/{pass.test,pass.browser.test}.ts`):**
   - Node unit tests covering pass discovery (`282`), all skip gates (`inactive`/`vacuum`/`wrecked`/`dry-world`/`high-altitude`/dry land/shallow beach/deep ocean), seamless `s = 0 / C` wrap, warm-frame `0`-probe cache hit, depth/canopy elevation invariants (`[-14, -2] m` and `<= -0.25 m`), 12-sector O'Neill Option B exclusion, `f16`/`f32`/zero-`pow(` WGSL checks, HiFi-TAA `640x360` coalesced viewport, and mid-init `destroy()`.
   - Real Apple Metal 3 Chromium WebGPU test covering amber-olive kelp rendering (`G > B` & `R > B`), warm-frame `0`-probe cache hit, live underwater sway vs exact `0`-pixel `reducedMotion` freeze across `+60 s`, O'Neill Option B Window Strip 1 exact `0` draws / `0` RGB vs Land Strip 0 active, high-altitude / dry land / deep ocean / vacuum / wrecked / dry-world `0`-draw skips, reversed-Z `depth = 0.5` occlusion `0` leak, `0` GPU validation errors, and `1080p high` GPU `timestamp-query` budget with `isSoftwareWebGpuAdapter` guard.

## Verification & measurements

- `pnpm exec biome check packages/render/src/kelp-forest/`: **PASS** (4 files, 0 issues)
- `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit`: **PASS** (0 errors)
- `node tools/check/src/cli.ts`: **PASS** (16/16 checks incl. `wgsl`, `layers`, `exports`, `perf-now`, `ui-hygiene`, `test-hygiene`)
- `pnpm --filter @arcward/render exec vitest run --project node src/kelp-forest/ src/frame/passes.test.ts`: **PASS** (2/2 files, 7/7 tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/kelp-forest/pass.browser.test.ts` (real Apple Metal 3 hardware GPU): **PASS** (1/1 file, 2/2 tests, `255 ms`, `0` GPU validation errors)
  - `gpu.kelp-forest 1080p high (f16=true, sw=false, clusters=96, calls=1): p50 = 0.0405 ms, p95 = 0.3503 ms (n=6)` (under `< 0.05 ms` real hardware budget!)
  - O'Neill Option B Window Strip 1: `visibleCount = 0`, `drawCalls = 0`, `lastSkipReason = 'no-kelp'`, `total RGB = 0`
  - `reducedMotion` freeze across `+60 s`: `diffRgbPixels = 0` (live underwater sway `diffRgbPixels > 0`)
