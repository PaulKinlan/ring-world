# 2026-12-09 — Volcanic Caldera Magma-Fissure & Vent Glow (`?flags=caldera-glow`, order `392`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm builder `bank-lip`)
- **Branch:** `antigravity/feat-render-caldera-glow`
- **Owned files (`6` brand-new files; zero edits outside owned paths):**
  - `packages/render/src/caldera-glow/placement.ts`
  - `packages/render/src/caldera-glow/caldera-glow.wgsl`
  - `packages/render/src/caldera-glow/pass.ts`
  - `packages/render/src/caldera-glow/pass.test.ts`
  - `packages/render/src/caldera-glow/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-caldera-glow.md`

## What Was Built

1. **Auto-discovered volcanic caldera nocturnal/twilight spectacle (`?flags=caldera-glow`, unused `order = PASS_ORDER.clouds + 82 = 392`):**
   - Renders luminous subterranean **magma-vent fissure glow & geothermal crater-floor heat blooms** pulsing gently inside volcanic calderas and rift troughs at dusk, twilight, and night (`sunElevRad <= 0.25`, fading smoothly to full intensity at `<= -0.08`, strict `0`-draw `'high-noon'` skip above `0.25`).
2. **Generator-gated volcanic regime & wrap-safe concentric vent grid (`placement.ts`):**
   - `'volcanic-rich'` on `volcanic-caldera-v1`, `'fissure-selective'` on `basalt-columns-v1` / `canyon-rift-v1`, strict `0`-draw `'non-volcanic'` skip on all other generators (`glacial-icecap-v1`, `coral-atoll-v1`, `salt-flats-v1`, `desert-dunes-v1`, `ring-v1`, etc.).
   - Concentric outward `72 m` grid (`±576 m` range, `high: 64` / `low: 32` cap) with warm-frame `0`-probe cache, zero per-frame heap allocations, 5-point cross crater/fissure concavity & relief filter, and injectable `CalderaGlowHeightSampler`.
   - **Strict O'Neill Option B glass window-strip exclusion (`isCalderaGlowInOneillWindow`):** normalizes even (`6`) & odd (`3`) bands via `windowBandPairCount(ring)` + `isOneillWindowStrip(ring, sNorm)` with `1.5%` margin checked at vent center and `±halfWidthM` edges before terrain probes.
   - Strict `0`-draw / `0`-`writeBuffer` skips: `uninitialized`, `disabled`, `non-volcanic`, `high-noon`, `wrecked`, `no-vents`, `zero-viewport`.
3. **Single instanced draw GPU pass (`caldera-glow.wgsl` + `pass.ts`):**
   - Single `draw(6, visibleCount)`, automatic `shader-f16` (`cgf16`/`cgvec2`/`cgvec3`/`cgvec4`) + `f32` fallback, exact `cylinderCamRelPos`, left-handed Arcward camera-facing horizontal billboard basis.
   - Molten amber-gold & incandescent crimson fissure core tapering upward into a smoky-orange crater-rim heat bloom with WCAG 2.3.1 calm geothermal breathing (`0.12..0.28 Hz`), zero `pow()`/derivatives, all `smoothstep(lo < hi)`, WCAG-calm additive HDR cap (`<= 0.48`), exact `0`-byte & `0`-px `reducedMotion` freeze (`animTimeS === 0`, `motionScale === 0`).
   - Hardware reversed-Z depth testing (`depthWriteEnabled: false`, `depthCompare: 'greater-equal'`), coalesced into depth-attached `ctx.sharedColorPass` with HiFi-TAA dynres-safe `applySharedColorViewport`, standalone `depthReadOnly: true` fallback (`try/finally`), `setRing()`, stale `#initToken` guard, clean `destroy()`.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (`16/16` checks incl. `wgsl`, `layers`, `exports`, `perf-now`, `test-hygiene`)**
- `./node_modules/.bin/biome check packages/render/src/caldera-glow/`: **PASS (`4` files, `0` issues)**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/caldera-glow/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (`2/2` files, `7/7` tests)**
  - Warm CPU packing (`packCalderaGlowInto`): **`0.0023 ms/frame`** (budget `< 0.05 ms/frame`).
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/caldera-glow/pass.browser.test.ts`): **PASS (`1/1` file, `3/3` tests in `167 ms`, `0` GPU validation errors)**
  - Verified amber-crimson fissure radiance (`avgR > 1.4*avgG`, `avgR > 2.2*avgB`), live `Renderer` coalescing (`lastCoalesced === true`), warm `0`-probe cache hit (`cacheHit=true, probes=0`), exact `0`-px `reducedMotion` freeze (`+40 s`), strict `high-noon` & `non-volcanic` (`glacial-icecap-v1`) `0`-draw/`0`-px skips, hardware reversed-Z occlusion (`0` leak).
  - **`1080p high` warm CPU encode (`f16=true, coalesced=true, vents=64, cacheHit=true, probes=0, software=false`):** **`p50 = 0.0100 ms`, `p95 = 0.0200 ms`** (`8×` under `<= 0.08 ms` real budget; `isSoftwareWebGpuAdapter`-guarded).
