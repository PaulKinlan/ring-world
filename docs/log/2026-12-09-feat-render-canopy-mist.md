# Session log — `?flags=canopy-mist`: Rising Morning Forest-Canopy Transpiration Mist & Sunlit Woodland Vapor Wisps

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-canopy-mist`
- **Scope:** 6 brand-new files strictly inside `packages/render/src/canopy-mist/**` + this log file (zero edits to `packages/core`, `valley-mist/`, `trees/`, `clouds/`, `cloud-virga/`, `lenticular-caps/`, `kelp-forest/`, `iceberg-drift/`, or `pnpm-lock.yaml`).

## What changed

1. **Deterministic Wooded-Valley Placement & Warm-Frame Cache (`packages/render/src/canopy-mist/placement.ts`):**
   - Auto-discovered behind `CANOPY_MIST_FLAG = 'canopy-mist'` at unused `CANOPY_MIST_PASS_ORDER = PASS_ORDER.clouds + 8` (`318`, cleanly between `lenticular-caps` `317` and `micro-life` `320`).
   - Wrap-safe `144 m` wooded-valley grid (`±7` cells ≈ `1,008 m`, `CANOPY_MIST_MAX_WISPS = 48`, zero per-frame allocations) with `CanopyMistCellCache` delivering exact `0` height probes on warm frames.
   - Injectable `CanopyHeightSampler` (defaulting to `syntheticHeightAt`), selecting forested mid-lowland slopes strictly inside `h in [14 m, computeCanopyCeilingM(ring)]` (`<= 420 m` and strictly below climate snowline), hovering `6–38 m` above wooded canopies, and strictly excluding oceans, beaches, high snow peaks, and O'Neill Option B glass window strips (`isCanopyMistInOneillWindow` checked at both anchor and downwind tip with `halfWidthM` + `1.5%` margin).
   - Strict `0`-draw fast-skips on `'inactive'`, `'vacuum'` (`density <= 0.02`), `'wrecked'`, `'high-altitude'` (`view.h > 1,400 m`), `'no-canopy'`, `'zero-viewport'`, and `'uninitialized'`.
2. **Transpiration Vapor Shader & Render Pass (`packages/render/src/canopy-mist/canopy-mist.wgsl`, `pass.ts`):**
   - Single instanced draw call (`draw(6, visible)`), `shader-f16` (`vec4<f16>` packed varyings) + `f32` fallback, exact `cylinderCamRelPos`, rising dual-harmonic transpiration vapor wisps with gentle wind curl (`exact 0-px reducedMotion freeze`), algebraic Henyey-Greenstein forward Mie scatter (`g = 0.56`, zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`) glowing backlit golden-hour amber (`R > B`) toward morning sun vs cool misty pearl-blue (`B > R`) in shade, WCAG-calm premultiplied alpha cap (`<= 0.28`), coalesced into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport(shared.encoder, ctx.targets?.internalWidth, ctx.targets?.internalHeight, ctx.width, ctx.height)` (`depthWriteEnabled: false`, reversed-Z `greater-equal`, standalone `depthReadOnly: true` fallback), zero-alloc `lightAtInto`, stale async init guard, and clean `destroy()`.
3. **Tests (`packages/render/src/canopy-mist/{pass.test,pass.browser.test}.ts`):**
   - Node unit tests covering pass discovery (`318`), all skip gates (`inactive`/`vacuum`/`wrecked`/`high-altitude`/ocean/beach/high snow), seamless `s = 0 / C` wrap, warm-frame `0`-probe cache hit, hover & canopy ceiling invariants, 12-sector O'Neill Option B exclusion, `f16`/`f32`/zero-`pow(` WGSL checks, HiFi-TAA `640x360` coalesced viewport, and mid-init `destroy()`.
   - Real Apple Metal 3 Chromium WebGPU test covering backlit golden-hour (`R > B`) vs shaded pearl-blue (`B > R`), warm-frame `0`-probe cache hit, live rising vapor motion vs exact `0`-pixel `reducedMotion` freeze across `+60 s`, O'Neill Option B Window Strip 1 exact `0` draws / `0` RGB vs Land Strip 0 active, high-altitude / ocean / high snow / vacuum / wrecked `0`-draw skips, reversed-Z `depth = 0.5` occlusion `0` leak, `0` GPU validation errors, and `1080p high` GPU `timestamp-query` budget with `isSoftwareWebGpuAdapter` guard.

## Verification & measurements

- `pnpm exec biome check packages/render/src/canopy-mist/`: **PASS** (4 files, 0 issues)
- `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit`: **PASS** (0 errors)
- `node tools/check/src/cli.ts`: **PASS** (16/16 checks incl. `wgsl`, `layers`, `exports`, `perf-now`, `ui-hygiene`, `test-hygiene`)
- `pnpm --filter @arcward/render exec vitest run --project node src/canopy-mist/ src/frame/passes.test.ts`: **PASS** (2/2 files, 7/7 tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/canopy-mist/pass.browser.test.ts` (real Apple Metal 3 hardware GPU): **PASS** (1/1 file, 2/2 tests, `221 ms`, `0` GPU validation errors)
  - `gpu.canopy-mist 1080p high (f16=true, sw=false, wisps=48, calls=1): p50 = 0.0270 ms, p95 = 0.0323 ms (n=6)` (nearly 2× under `< 0.05 ms` real hardware budget!)
  - O'Neill Option B Window Strip 1: `visibleCount = 0`, `drawCalls = 0`, `lastSkipReason = 'no-canopy'`, `total RGB = 0`
  - `reducedMotion` freeze across `+60 s`: `diffRgbPixels = 0` (live rising motion `diffRgbPixels > 0`)
