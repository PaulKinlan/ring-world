# 2026-12-09 — Gliding Subsurface Shallow-Lagoon Manta Rays & Reef Schools (`?flags=lagoon-manta`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-lagoon-manta`
- **Owned files (6 brand-new files, zero edits to `packages/core`, `water/`, `reef-shoals/`, `kelp-forest/`, other render passes, or `pnpm-lock.yaml`):**
  - `packages/render/src/lagoon-manta/placement.ts`
  - `packages/render/src/lagoon-manta/lagoon-manta.wgsl`
  - `packages/render/src/lagoon-manta/pass.ts`
  - `packages/render/src/lagoon-manta/pass.test.ts`
  - `packages/render/src/lagoon-manta/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-lagoon-manta.md`

## What Was Built

1. **Auto-discovered flag-gated pass (`?flags=lagoon-manta`):**
   - `LAGOON_MANTA_FLAG = 'lagoon-manta'`
   - `LAGOON_MANTA_PASS_ORDER = PASS_ORDER.clouds + 58` (`368`, strictly after `arch-earthshine` `367` and well before `post` `400`, inside the coalesced post-water band)
   - Coalesces into depth-attached `ctx.sharedColorPass` with HiFi-TAA dynamic-resolution-safe `applySharedColorViewport(shared.encoder, hifiCtx.targets?.internalWidth, hifiCtx.targets?.internalHeight, ctx.width, ctx.height)` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true` fallback when `sharedColorPass` is absent).
   - Strict `0`-draw / `0`-writeBuffer fast-skips on `inactive`, `night` (`sunElevRad <= 0.04 || sunVisible <= 0.08`), `frozen-biome` (`glacial-icecap-v1` or `star.luminositySun < 0.25`), `airless` (`atmosphere.density <= 0.02`), `wrecked` (`ring.condition === 'wrecked'`), `high-altitude` (`camH > 1200 m`), and `no-lagoon` (`ring.oceanFraction <= 0.005` or 0 shallow-lagoon cells).

2. **Wrap-safe shallow turquoise lagoon grid & warm-frame cache (`placement.ts`):**
   - `48 m` wrap-safe `(s, u)` shallow-lagoon grid (`±10` cells = `480 m` radius, capped at `LAGOON_MANTA_MAX_INSTANCES = 128`, quality caps `low: 56`, `high: 128`) using deterministic 64-bit `mix64` hashing, with richer tropical density on `coral-atoll-v1`, `braided-delta-v1`, and `archipelago-v1`.
   - Injectable `LagoonMantaHeightSampler` defaulting to `syntheticHeightRaw`, strictly gating sunlit shallow turquoise seabeds (`-18.0 m <= h <= -1.5 m`), excluding dry land, deep open ocean, frozen biomes, and O'Neill Option B glass window strips (`isLagoonMantaInOneillWindow`, both even `6` and odd `3` bands, `1.5%` mullion margin checked at both cell center and jittered anchor).
   - Warm-frame `0`-probe cache (`cacheHit === true`), zero per-frame heap allocations, and smooth water-depth attenuation (`depthVis`) so shallow `-2..-7 m` mantas read crisp dark indigo silhouettes while deeper `-14..-18 m` mantas blend softly into turquoise water.

3. **Single-draw `shader-f16` + `f32` wing-flap & banking-arc shader (`lagoon-manta.wgsl`, `pass.ts`):**
   - Single instanced draw (`draw(6, visible)`), `shader-f16` (`lmf16`/`lmvec4`) + `f32` fallback, exact `cylinderCamRelPos(ds, du, h0, frame.cameraRing.z, frame.ring.x)`, premultiplied alpha blending.
   - Two distinct subsurface silhouettes:
     - `kind 0`: graceful winged manta ray silhouettes (swept diamond pectoral wings with traveling algebraic wing-flap wave, forward cephalic lobes, trailing whip tail, and subtle dorsal rim highlight) gliding along slow banking elliptical arcs.
     - `kind 1`: fluid companion shallow-reef fish schools cruising around shallow shelves.
   - Strictly zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`, exact `0`-px `reducedMotion` freeze (`LAGOON_MANTA_FROZEN_TIME_S = 18.8`), stale `#initToken` async init cancellation, clean `destroy()`, and shared `isSoftwareWebGpuAdapter(adapter)` guard in `pass.browser.test.ts`.

## Verification & Measurements

- `biome check packages/render/src/lagoon-manta/`: **PASS** (`4` files, `0` issues).
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS** (`0` errors).
- `node tools/check/src/cli.ts`: **PASS** (`16/16` checks incl. `layers`, `determinism`, `wgsl`, `perf-now`, `exports`, `test-hygiene`).
- `@arcward/render` Node Vitest (`src/lagoon-manta/pass.test.ts src/frame/passes.test.ts`): **PASS** (`2/2` files, `6/6` tests, `1.06 s`):
  - Warm-frame CPU pack (`measureBudget`, hoisted sampler): **`0.0244 ms` raw / `0.0244 ms` normalised (`factor=1.00`)**, well below the `0.15 ms` real budget.
  - Verified HiFi-TAA dynamic resolution coalesced viewport (`640×360`), `0`-probe warm-frame cache, shallow lagoon gating (`-18 m <= h <= -1.5 m`), deep sea / dry land rejection, `glacial-icecap-v1` `frozen-biome` skip, `night` `0`-draw/`0`-writeBuffer skip, O'Neill Option B exclusion (`even 6` & `odd 3` bands), `reducedMotion` freeze, and WGSL hygiene.
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/lagoon-manta/pass.browser.test.ts`): **PASS** (`1/1` file, `3/3` tests, `220 ms`, `0` GPU validation errors):
  - **`gpu.lagoon-manta 1080p high (f16=true, sw=false, drawn=128, calls=1): p50 = 0.0375 ms, p95 = 0.3223 ms (n=16)`** — strictly under the `< 0.05 ms` Apple Metal 3 real hardware GPU budget!
  - Verified `lastCoalesced === true`, subsurface indigo-teal silhouettes clearly darkening sunlit turquoise lagoon water, live banking & wing-flap motion vs exact `0`-px `reducedMotion` freeze (`+25 s`), `night` & `glacial-icecap-v1` `0`-draw/`0`-px skips, O'Neill Option B Window Strip `0`-draw/`0`-px skip vs Land Strip active, high-altitude (`> 1200 m`) `0`-draw skip, and reversed-Z occlusion (`depth = 0.5`) `0` leak.
