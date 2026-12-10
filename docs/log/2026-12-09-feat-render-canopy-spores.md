# 2026-12-09 — Sunlit Woodland Golden Pollen & Dusk Forest Spores (`?flags=canopy-spores`, order `399`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm builder `bank-lip`)
- **Branch:** `antigravity/feat-render-canopy-spores`
- **Owned files (`6` brand-new files; zero edits outside owned paths):**
  - `packages/render/src/canopy-spores/placement.ts`
  - `packages/render/src/canopy-spores/canopy-spores.wgsl`
  - `packages/render/src/canopy-spores/pass.ts`
  - `packages/render/src/canopy-spores/pass.test.ts`
  - `packages/render/src/canopy-spores/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-canopy-spores.md`

## What Was Built

1. **Auto-discovered woodland daylight & twilight spectacle (`?flags=canopy-spores`, unused `order = PASS_ORDER.clouds + 89 = 399`):**
   - Renders softly drifting golden **woodland pollen motes by day & luminous emerald-amber forest spores at dusk** suspended `0.8–24 m` above forested meadows, cloud forests, terraced gardens & O'Neill Option B Land Strips.
2. **Generator-gated wrap-safe concentric `48 m` grid (`placement.ts`):**
   - `'lush-rich'` on `cloud-forest-v1`, `terraced-garden-v1`, `karst-towers-v1`, and `braided-delta-v1`; `'woodland'` on `ring-v1`, `oneill-banded-v1`, `archipelago-v1`, `alpine-fjord-v1`, etc.; strict `0`-draw `'barren-skip'` on `desert-dunes-v1`, `salt-flats-v1`, `glacial-icecap-v1`, and `volcanic-caldera-v1`.
   - Concentric outward `48 m` woodland grid (`±336 m` range, `5 m <= h <= 360 m`, `high: 128` / `low: 64` cap) with warm-frame `0`-probe cell & AGL caches (`AGL > 120 m -> 'high-altitude'` skip), zero per-frame heap allocations, and injectable `CanopySporesHeightSampler`.
   - **Strict pre-probe O'Neill Option B glass window-strip exclusion (`isCanopySporesInOneillWindow`):** normalizes even (`6`) & odd (`3`) bands via `windowBandPairCount(ring)` + `isOneillWindowStrip(ring, sNorm)` with `1.5%` + drift-margin checked before terrain probes.
   - Strict `0`-draw / `0`-`writeBuffer` skips: `uninitialized`, `disabled`, `barren-skip`, `deep-night (< -0.18 rad)`, `vacuum (<= 0.02)`, `wrecked`, `high-altitude (> 120 m AGL)`, `no-woodland`, `zero-viewport`.
3. **Single instanced draw GPU pass (`canopy-spores.wgsl` + `pass.ts`):**
   - Single `draw(6, visibleCount)`, automatic `shader-f16` (`csf16`/`csvec2`/`csvec3`/`csvec4`) + `f32` fallback, exact `cylinderCamRelPos`, left-handed Arcward camera-facing billboard basis.
   - Buoyant Brownian updraft drift + soft bokeh air-mote glow shifting smoothly from warm sunlit gold by day (`sunElevRad > 0.14`) to emerald-amber twilight spores at dusk (`<= -0.02`), zero `pow()`/derivatives, all `smoothstep(lo < hi)`, WCAG-calm additive HDR cap (`<= 0.38`), exact `0`-byte & `0`-px `reducedMotion` freeze (`animTimeS === 0`, `motionScale === 0`).
   - Hardware reversed-Z depth test (`depthWriteEnabled: false`, `greater-equal`), coalesced into depth-attached `ctx.sharedColorPass` with HiFi-TAA dynres-safe `applySharedColorViewport`, standalone `depthReadOnly: true` fallback (`try/finally`), `setRing()`, stale `#initToken` guard, clean `destroy()`.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (`16/16` checks incl. `wgsl`, `layers`, `exports`, `perf-now`, `test-hygiene`)**
- `./node_modules/.bin/biome check packages/render/src/canopy-spores/`: **PASS (`4` files, `0` issues)**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/canopy-spores/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (`2/2` files, `7/7` tests)**
  - Warm CPU packing (`packCanopySporesInto`): **`0.0035 ms/frame`** (budget `< 0.05 ms/frame`).
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/canopy-spores/pass.browser.test.ts`): **PASS (`1/1` file, `3/3` tests in `125 ms`, `0` GPU validation errors)**
  - Verified daytime golden pollen (`avgR > 1.15*avgB`) vs dusk emerald-amber shift (`G/R` rises), live `Renderer` coalescing (`lastCoalesced === true`), warm `0`-probe cell & AGL cache hit (`cacheHit=true, probes=0`), exact `0`-px `reducedMotion` freeze (`+45 s`), strict `deep-night` & `barren-skip` `0`-draw/`0`-px skips, hardware reversed-Z occlusion (`0` leak).
  - **`1080p high` warm CPU encode (`f16=true, coalesced=true, spores=128, cacheHit=true, probes=0, software=false`):** **`p50 = 0.0150 ms`, `p95 = 0.0250 ms`** (`5×` under `<= 0.08 ms` real budget; `isSoftwareWebGpuAdapter`-guarded).
