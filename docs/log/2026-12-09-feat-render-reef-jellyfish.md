# Session Log: Translucent Shallow-Lagoon Moon-Jellyfish Blooms (`?flags=reef-jellyfish`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-reef-jellyfish`
- **Scope:** Strictly inside `packages/render/src/reef-jellyfish/**` + this log (zero edits to `packages/core`, `reef-shoals/`, `lagoon-manta/`, `ocean-dolphins/`, `bioluminescent-surf/`, other render passes, or `pnpm-lock.yaml`).

## What was built

Added a self-contained, opt-in WebGPU render pass (`?flags=reef-jellyfish`, `order = PASS_ORDER.clouds + 87 = 397`) that renders serene blooms of translucent shallow-lagoon moon-jellyfish (*Aurelia* silhouettes) pulsing gently beneath sunlit coral-lagoon water by day and glowing softly cyan-violet bioluminescent at dusk and night.

### Files added

1. `packages/render/src/reef-jellyfish/placement.ts`
   - Concentric outward wrap-safe `32 m` shallow-lagoon grid (`-14.0 m <= h <= -1.2 m` with `>= 3` water neighbors `<= -0.8 m`, `~215 m` radius, quality caps `low: 48` / `high: 96`).
   - Deterministic 64-bit `mix64` hashed cell seeds anchored to `(cellS, cellU)`, zero per-frame heap allocations via reusable `ReefJellyfishScratch` + warm-frame `0`-probe cell & dedicated `cacheCamGroundKey` camera AGL caches (`0` bathymetry probes on steady frames, including steady high-altitude `AGL > 140 m` skips).
   - Subsurface anchor height strictly `0.3–3.2 m` below sea level (`h < 0`), calm WCAG 2.3.1 pulsation frequency (`0.18..0.32 Hz`, zero strobing), and `48 B` (`12 × f32`, `3 × vec4<f32>`) packed instance layout.
   - Strict O'Neill Option B glass window-strip exclusion (`windowBandPairCount` + `isOneillWindowStrip`, normalizing even `6` and odd `3` bands with `1.5%` edge margin checked at cell center, anchor, and `±driftSpanM` strictly BEFORE bathymetry probing so recessed `-8 m` glass strips never spawn jellyfish).
   - Strict `0`-draw / `0`-`writeBuffer` CPU skip reasons: `inactive`, `arid-biome`, `wrecked`, `high-altitude` (`AGL > 140 m`), `no-shallows`, `zero-viewport`.
2. `packages/render/src/reef-jellyfish/reef-jellyfish.wgsl`
   - Single instanced draw (`draw(6, visibleCount)`), dual `shader-f16` (`rjf16` / `rjvec4`) + `f32` fallback, exact curved-ring `cylinderCamRelPos`.
   - Pulsing translucent radial dome umbrella bell with undulating scalloped rim + 4 clover-leaf horseshoe gonads + waving trailing translucent oral arms & fine marginal filaments.
   - Smooth lighting transition from pale opalescent lavender-ivory by day to calm pulsing cyan-violet bioluminescence at dusk/night, using a **hue-preserving HDR cap (`<= 0.44`)** so high-chroma night cyan-violet does not desaturate from component clipping.
   - Premultiplied alpha composite, zero `pow()` / zero screen-space derivatives, strictly ordered `smoothstep(lo < hi)`, exact `0`-px `reducedMotion` freeze (`REEF_JELLYFISH_FROZEN_TIME_S = 16.4 s`).
3. `packages/render/src/reef-jellyfish/pass.ts`
   - Coalesces into depth-attached `ctx.sharedColorPass` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`) with HiFi-TAA `applySharedColorViewport`, standalone `depthReadOnly: true` fallback inside `try/finally`, stale `#initToken` async cancellation guard, and clean `destroy()`.
4. `packages/render/src/reef-jellyfish/pass.test.ts` & `packages/render/src/reef-jellyfish/pass.browser.test.ts`
   - Unit tests covering auto-discovery, `order = 397`, determinism, wrap safety, O'Neill Option B even `6` & odd `3` glass exclusion, static/altitude skip reasons, `reducedMotion` freeze, warm-frame `0`-probe cache hit, and CPU pack budget.
   - Real WebGPU Chromium browser tests (`isSoftwareWebGpuAdapter`-guarded) verifying disabled `0` draws, coalesced `1`-draw day opalescent + dusk/night cyan-violet bioluminescence (`deltaB > deltaR`), live bell pulsation, exact `0`-px `reducedMotion` freeze across `+20 s`, Option B `-8 m` glass exclusion, `AGL > 140 m` skip, reversed-Z occlusion with `0` leak, dual `f32` & `shader-f16` compilation with `0` GPU validation errors, and `1080p high` hardware GPU budget.

## Real-GPU Discovery & Fix

During the initial Apple Metal 3 WebGPU browser verification run, `sumDeltaRgb(bare, nightShot)` showed `deltaR (98658) > deltaB (74894)` because component-wise `min(rawRgb, vec3<f32>(0.44))` clipped blue (`0.96 -> 0.44`) and green (`0.84 -> 0.44`) while leaving red nearly untouched, desaturating nighttime cyan-violet bioluminescence toward grey over the dark teal lagoon backdrop. Replacing component clipping with a hue-preserving HDR peak scale (`select(rawRgb, rawRgb * (hdrCap / max(peak, 0.0001)), peak > hdrCap)`) restored rich cyan-violet bioluminescence while keeping all channels strictly `<= 0.44`, passing all 3 WebGPU tests immediately.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (16/16 checks)**
- `./node_modules/.bin/biome check packages/render/src/reef-jellyfish`: **PASS (4 files, 0 issues)**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/render --project node src/reef-jellyfish/pass.test.ts src/frame/passes.test.ts`: **PASS (2/2 files, 8/8 tests)**
  - `cpu.reef-jellyfish warm pack`: **`0.0450 ms`** raw / **`0.0450 ms`** normalized (`< 0.15 ms` target, `3.3x` under budget)
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/reef-jellyfish/pass.browser.test.ts`: **PASS (1/1 file, 3/3 tests, `168 ms`, `0` GPU validation errors)**
  - Hardware GPU: Apple Metal 3 (`f16=true`, `sw=false`, `1080p high`, `drawn=96`, `calls=1`): **`p50 = 0.0525 ms`**, **`p95 = 0.3459 ms`** (`n = 16`, `<= 0.15 ms` median target)
