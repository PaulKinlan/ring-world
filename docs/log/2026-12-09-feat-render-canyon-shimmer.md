# 2026-12-09 — Sunlit Badlands & Desert Red-Rock Thermal Heat-Haze Shimmer (`?flags=canyon-shimmer`, order `327`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm builder `bank-lip`)
- **Branch:** `antigravity/feat-render-canyon-shimmer`
- **Note on `PASS_ORDER`:** Verified `origin/main` first; `325 = PASS_ORDER.clouds + 15` is occupied by `TERMINATOR_WEATHER_PASS_ORDER` / `ECOLOGY_PASS_ORDER`, and `326` is assigned to `lagoon-turtles` (`#4440`), so this pass uses verified-unused **`327 = PASS_ORDER.clouds + 17`**.
- **Owned files (`6` brand-new files; zero edits outside owned paths):**
  - `packages/render/src/canyon-shimmer/placement.ts`
  - `packages/render/src/canyon-shimmer/canyon-shimmer.wgsl`
  - `packages/render/src/canyon-shimmer/pass.ts`
  - `packages/render/src/canyon-shimmer/pass.test.ts`
  - `packages/render/src/canyon-shimmer/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-canyon-shimmer.md`

## What Was Built

1. **Auto-discovered arid badlands & desert thermal spectacle (`?flags=canyon-shimmer`, unused `order = PASS_ORDER.clouds + 17 = 327`):**
   - Renders warm rising convective thermal-shimmer veils & sun-drenched ochre canyon-floor radiance rising softly off baked sandstone mesas, hoodoos, canyon rims, dunes, and salt flats during midday/afternoon solar heating (`sunElevRad >= 0.22`).
2. **Generator-gated wrap-safe concentric `72 m` grid (`placement.ts`):**
   - `'arid-rich'` on `badlands-hoodoos-v1`, `mesa-buttes-v1`, `canyon-rift-v1`, `desert-dunes-v1`, and `salt-flats-v1`; strict `0`-draw `'non-arid'` skip on all polar, lush, ocean, volcanic, and temperate generators.
   - Concentric outward `72 m` grid (`±576 m` range, `h >= 2 m`, `high: 64` / `low: 32` cap) with dedicated warm-frame `0`-probe AGL cache (`AGL > 260 m` steady frames take `0` probes) + cell cache, zero per-frame heap allocations, and injectable `CanyonShimmerHeightSampler`.
   - **Strict pre-probe O'Neill Option B glass window-strip exclusion (`isCanyonShimmerInOneillWindow`):** normalizes even (`6`) & odd (`3`) bands via `windowBandPairCount(ring)` + `isOneillWindowStrip(ring, sNorm)` with `1.5%` + `halfWidthM` pre-probe margin.
   - All 9 strict `0`-draw / `0`-`writeBuffer` skips: `uninitialized`, `disabled`, `non-arid`, `cool-sun (< 0.22 rad)`, `vacuum (<= 0.02)`, `wrecked`, `high-altitude (> 260 m AGL)`, `no-ground`, `zero-viewport`.
3. **Single instanced draw GPU pass (`canyon-shimmer.wgsl` + `pass.ts`):**
   - Single `draw(6, visibleCount)`, automatic `shader-f16` (`shf16`/`shvec2`/`shvec3`/`shvec4`) + `f32` fallback, exact `cylinderCamRelPos`, left-handed Arcward camera-facing horizontal billboard basis.
   - Upward convective wave-rippled golden-ochre heat haze veil (premultiplied alpha, WCAG-calm HDR cap `<= 0.28`), zero `pow()`/derivatives, all `smoothstep(lo < hi)`, exact `0`-byte & `0`-px `reducedMotion` freeze (`animTimeS === 0`, `motionScale === 0`).
   - Hardware reversed-Z depth test (`depthWriteEnabled: false`, `greater-equal`), coalesced into depth-attached `ctx.sharedColorPass` with HiFi-TAA dynres-safe `applySharedColorViewport`, standalone `depthReadOnly: true` fallback (`try/finally`), `setRing()`, stale `#initToken` guard, clean `destroy()`.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (`16/16` checks incl. `wgsl`, `layers`, `exports`, `perf-now`, `test-hygiene`)**
- `./node_modules/.bin/biome check packages/render/src/canyon-shimmer/`: **PASS (`4` files, `0` issues)**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/canyon-shimmer/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (`2/2` files, `7/7` tests)**
  - Warm CPU packing (`packCanyonShimmerInto`): **`0.0031 ms/frame`** (budget `< 0.05 ms/frame`), steady high-altitude AGL cache pinned at `0` probes.
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/canyon-shimmer/pass.browser.test.ts`): **PASS (`1/1` file, `3/3` tests in `172 ms`, `0` GPU validation errors)**
  - Verified golden-ochre convective shimmer (`avgR > 1.2*avgB`), live `Renderer` coalescing (`lastCoalesced === true`), warm `0`-probe cache hit (`cacheHit=true, probes=0`), exact `0`-px `reducedMotion` freeze (`+45 s`), strict `cool-sun` & `non-arid` `0`-draw/`0`-px skips, hardware reversed-Z occlusion (`0` leak).
  - **`1080p high` warm CPU encode (`f16=true, coalesced=true, veils=64, cacheHit=true, probes=0, software=false`):** **`p50 = 0.0050 ms`, `p95 = 0.0150 ms`** (`16×` under `<= 0.08 ms` real budget; `isSoftwareWebGpuAdapter`-guarded).
