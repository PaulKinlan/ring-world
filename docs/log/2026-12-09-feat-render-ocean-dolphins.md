# 2026-12-09 — Breaching Coastal Dolphin Pods & Sunlit Silver Splash Arcs (`?flags=ocean-dolphins`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-ocean-dolphins`
- **Owned files (6 brand-new files, zero edits to `packages/core`, `ocean-spouts/`, `lagoon-manta/`, `water/`, other render passes, or `pnpm-lock.yaml`):**
  - `packages/render/src/ocean-dolphins/placement.ts`
  - `packages/render/src/ocean-dolphins/ocean-dolphins.wgsl`
  - `packages/render/src/ocean-dolphins/pass.ts`
  - `packages/render/src/ocean-dolphins/pass.test.ts`
  - `packages/render/src/ocean-dolphins/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-ocean-dolphins.md`

## What Was Built

1. **Auto-discovered flag-gated pass (`?flags=ocean-dolphins`):**
   - `OCEAN_DOLPHINS_FLAG = 'ocean-dolphins'`
   - `OCEAN_DOLPHINS_PASS_ORDER = PASS_ORDER.clouds + 62` (`372`, strictly after `oneill-mirror-glint` `371` and well before `post` `400`, inside the coalesced post-water band)
   - Coalesces into depth-attached `ctx.sharedColorPass` with HiFi-TAA dynamic-resolution-safe `applySharedColorViewport(shared.encoder, hifiCtx.targets?.internalWidth, hifiCtx.targets?.internalHeight, ctx.width, ctx.height)` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true` fallback when `sharedColorPass` is absent).
   - Strict `0`-draw / `0`-writeBuffer fast-skips on `inactive`, `night` (`sunElevRad <= 0.04 || sunVisible <= 0.08`), `frozen-biome` (`glacial-icecap-v1` or `star.luminositySun < 0.25`), `airless` (`atmosphere.density <= 0.02`), `wrecked` (`ring.condition === 'wrecked'`), `high-altitude` (`camH > 900 m`), and `no-bays` (`ring.oceanFraction <= 0.005` or 0 coastal-bay pods).

2. **Wrap-safe coastal-bay pod grid & warm-frame cache (`placement.ts`):**
   - `80 m` wrap-safe `(s, u)` coastal-bay grid (`±8` cells = `640 m` radius, capped at `OCEAN_DOLPHINS_MAX_INSTANCES = 128`, quality caps `low: 56`, `high: 128`) using deterministic 64-bit `mix64` hashing, with richer pod density on `archipelago-v1`, `coral-atoll-v1`, `braided-delta-v1`, and `basalt-columns-v1`.
   - Injectable `OceanDolphinsHeightSampler` defaulting to `syntheticHeightRaw`, strictly gating coastal-bay depths (`-45.0 m <= h <= -4.0 m`), excluding dry land, shallow mudflats (`> -4 m`), abyssal deep ocean (`< -45 m`), frozen biomes, and O'Neill Option B glass window strips (`isOceanDolphinsInOneillWindow`, both even `6` and odd `3` bands, `1.5%` mullion margin checked at both cell center and member anchor).
   - Spawns synchronized echelon pods of 3–4 dolphins per bay cell with staggered `0.11` phase steps, parabolic breach apexes `2.4–4.5 m`, warm-frame `0`-probe cache (`cacheHit === true`), and zero per-frame heap allocations.

3. **Single-draw `shader-f16` + `f32` parabolic leap & spray-crescent shader (`ocean-dolphins.wgsl`, `pass.ts`):**
   - Single instanced draw (`draw(6, visible)`), `shader-f16` (`odf16`/`odvec4`) + `f32` fallback, exact `cylinderCamRelPos(ds, du, hWorld, frame.cameraRing.z, frame.ring.x)`, premultiplied alpha blending with WCAG-calm HDR clamp (`OCEAN_DOLPHINS_HDR_CAP = 0.42`).
   - Algebraic parabolic breach trajectory (`z = 4 * u * (1 - u) * arcH`, collapsing submerged dolphins cleanly to zero-area quads), arched sleek slate-blue dolphin silhouette pitching along the parabolic tangent (falcate dorsal fin, tapered rostrum, forked tail fluke, sunlit dorsal glint) over a trailing silver-white water-spray crescent & surface splash crown.
   - Strictly zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`, exact `0`-px `reducedMotion` freeze (`OCEAN_DOLPHINS_FROZEN_TIME_S = 11.2`), stale `#initToken` async init cancellation, clean `destroy()`, and shared `isSoftwareWebGpuAdapter(adapter)` guard in `pass.browser.test.ts`.

## Verification & Measurements

- `biome check packages/render/src/ocean-dolphins/`: **PASS** (`4` files, `0` issues).
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS** (`0` errors).
- `node tools/check/src/cli.ts`: **PASS** (`16/16` checks incl. `layers`, `determinism`, `wgsl`, `perf-now`, `exports`, `test-hygiene`).
- `@arcward/render` Node Vitest (`src/ocean-dolphins/pass.test.ts src/frame/passes.test.ts`): **PASS** (`2/2` files, `6/6` tests, `2.24 s`):
  - Warm-frame CPU pack (`measureBudget`, hoisted sampler): **`0.0147 ms` raw / `0.0147 ms` normalised (`factor=1.00`)**, well below the `0.15 ms` real budget.
  - Verified HiFi-TAA dynamic resolution coalesced viewport (`640×360`), `0`-probe warm-frame cache, coastal-bay gating (`-45 m <= h <= -4 m`), mudflat / dry land / abyssal ocean rejection, `glacial-icecap-v1` `frozen-biome` skip, `night` `0`-draw/`0`-writeBuffer skip, O'Neill Option B exclusion (`even 6` & `odd 3` bands), `reducedMotion` freeze, and WGSL hygiene.
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/ocean-dolphins/pass.browser.test.ts`): **PASS** (`1/1` file, `3/3` tests, `205 ms`, `0` GPU validation errors):
  - **`gpu.ocean-dolphins 1080p high (f16=true, sw=false, drawn=128, calls=1): p50 = 0.0274 ms, p95 = 0.0794 ms (n=16)`** — nearly 2× under the `< 0.05 ms` Apple Metal 3 real hardware GPU budget!
  - Verified `lastCoalesced === true`, breaching coastal pods & silver spray arcs, live parabolic arc motion vs exact `0`-px `reducedMotion` freeze (`+25 s`), `night` & `glacial-icecap-v1` `0`-draw/`0`-px skips, O'Neill Option B Window Strip `0`-draw/`0`-px skip vs Land Strip active, high-altitude (`> 900 m`) `0`-draw skip, and reversed-Z occlusion (`depth = 0.5`) `0` leak.
