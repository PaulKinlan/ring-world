# 2026-12-09 — Alpine & Glacial Wind-Sheared Snowfall Squall Curtains (`?flags=snow-squalls`, order `395`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm builder `bank-lip`)
- **Branch:** `antigravity/feat-render-snow-squalls`
- **Owned files (`6` brand-new files; zero edits outside owned paths):**
  - `packages/render/src/snow-squalls/placement.ts`
  - `packages/render/src/snow-squalls/snow-squalls.wgsl`
  - `packages/render/src/snow-squalls/pass.ts`
  - `packages/render/src/snow-squalls/pass.test.ts`
  - `packages/render/src/snow-squalls/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-snow-squalls.md`

## What Was Built

1. **Auto-discovered alpine & glacial winter spectacle (`?flags=snow-squalls`, unused `order = PASS_ORDER.clouds + 85 = 395`):**
   - Renders sweeping volumetric wind-tilted winter snowfall sheets & shimmering crystalline flake curtains drifting across snowy alpine ridges, fjords, icecaps, and proglacial lagoons.
2. **Generator- & altitude-gated wrap-safe concentric `96 m` grid (`placement.ts`):**
   - `'polar-rich'` on `glacial-icecap-v1`, `alpine-fjord-v1`, and `glacial-lagoons-v1`; `'alpine-selective'` on high peaks (`h >= 220 m`) across temperate/mountain generators; strict `0`-draw `'warm-arid'` skip on `desert-dunes-v1`, `coral-atoll-v1`, `salt-flats-v1`, `mesa-buttes-v1`, and `volcanic-caldera-v1`.
   - Concentric outward `96 m` grid (`±768 m` range, `high: 64` / `low: 32` cap) with warm-frame `0`-probe cache, zero per-frame heap allocations, and injectable `SnowSquallsHeightSampler`.
   - **Strict O'Neill Option B glass window-strip exclusion (`isSnowSquallsInOneillWindow`):** normalizes even (`6`) & odd (`3`) bands via `windowBandPairCount(ring)` + `isOneillWindowStrip(ring, sNorm)` with `1.5%` + `halfWidthM` pre-probe margin.
   - Strict `0`-draw / `0`-`writeBuffer` skips: `uninitialized`, `disabled`, `warm-arid`, `vacuum (<= 0.02)`, `wrecked`, `no-squalls`, `zero-viewport`.
3. **Single instanced draw GPU pass (`snow-squalls.wgsl` + `pass.ts`):**
   - Single `draw(6, visibleCount)`, automatic `shader-f16` (`sqf16`/`sqvec2`/`sqvec3`/`sqvec4`) + `f32` fallback, exact `cylinderCamRelPos`, left-handed Arcward camera-facing horizontal billboard basis.
   - Wind-sheared diagonal snowfall streaks + sparkling ice-flake micro-glint + sunlit silver-blue translucency (premultiplied alpha, WCAG-calm HDR cap `<= 0.34`), zero `pow()`/derivatives, all `smoothstep(lo < hi)`, exact `0`-byte & `0`-px `reducedMotion` freeze (`animTimeS === 0`, `motionScale === 0`).
   - Hardware reversed-Z depth test (`depthWriteEnabled: false`, `greater-equal`), coalesced into depth-attached `ctx.sharedColorPass` with HiFi-TAA dynres-safe `applySharedColorViewport`, standalone `depthReadOnly: true` fallback (`try/finally`), `setRing()`, stale `#initToken` guard, clean `destroy()`.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (`16/16` checks incl. `wgsl`, `layers`, `exports`, `perf-now`, `test-hygiene`)**
- `./node_modules/.bin/biome check packages/render/src/snow-squalls/`: **PASS (`4` files, `0` issues)**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/snow-squalls/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (`2/2` files, `7/7` tests)**
  - Warm CPU packing (`packSnowSquallsInto`): **`0.0033 ms/frame`** (budget `< 0.05 ms/frame`).
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/snow-squalls/pass.browser.test.ts`): **PASS (`1/1` file, `3/3` tests in `140 ms`, `0` GPU validation errors)**
  - Verified sunlit silver-blue wind-sheared snow curtains (`avgB >= 0.95*avgR`), live `Renderer` coalescing (`lastCoalesced === true`), warm `0`-probe cache hit (`cacheHit=true, probes=0`), exact `0`-px `reducedMotion` freeze (`+45 s`), strict `warm-arid` & `vacuum` `0`-draw/`0`-px skips, hardware reversed-Z occlusion (`0` leak).
  - **`1080p high` warm CPU encode (`f16=true, coalesced=true, squalls=64, cacheHit=true, probes=0, software=false`):** **`p50 = 0.0100 ms`, `p95 = 0.0250 ms`** (`8×` under `<= 0.08 ms` real budget; `isSoftwareWebGpuAdapter`-guarded).
