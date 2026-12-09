# 2026-12-09 — Wind-Whipped Coastal Sea-Cliff Spray & Surf Spindrift Plumes (`?flags=cliff-spray`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-cliff-spray`
- **Owned files (6 brand-new files, zero edits to `packages/core`, `coastal-surf/`, `waterfalls/`, `water/`, other render passes, or `pnpm-lock.yaml`):**
  - `packages/render/src/cliff-spray/placement.ts`
  - `packages/render/src/cliff-spray/cliff-spray.wgsl`
  - `packages/render/src/cliff-spray/pass.ts`
  - `packages/render/src/cliff-spray/pass.test.ts`
  - `packages/render/src/cliff-spray/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-cliff-spray.md`

## What Was Built

1. **Auto-discovered flag-gated pass (`?flags=cliff-spray`):**
   - `CLIFF_SPRAY_FLAG = 'cliff-spray'`
   - `CLIFF_SPRAY_PASS_ORDER = PASS_ORDER.clouds + 55` (`365`, strictly after `circumzenithal-arc` `364` and well before `post` `400`, inside the coalesced post-water band)
   - Coalesces into depth-attached `ctx.sharedColorPass` with HiFi-TAA dynamic-resolution-safe `applySharedColorViewport(shared.encoder, hifiCtx.targets?.internalWidth, hifiCtx.targets?.internalHeight, ctx.width, ctx.height)` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true` fallback when `sharedColorPass` is absent).
   - Strict `0`-draw fast-skips on `inactive`, `airless` (`atmosphere.density <= 0.02`), `wrecked` (`ring.condition === 'wrecked'`), `high-altitude` (`camH > 1400 m`), `no-sea-cliffs` (`ring.oceanFraction <= 0.005` or 0 steep coastal cliff cells), and `zero-viewport`.

2. **Wrap-safe coastal sea-cliff detection & warm-frame cache (`placement.ts`):**
   - `64 m` wrap-safe `(s, u)` coastal-cliff grid (`±10` cells = `640 m` radius, capped at `CLIFF_SPRAY_MAX_INSTANCES = 128`, quality caps `low: 56`, `high: 128`) using deterministic 64-bit `mix64` hashing.
   - Injectable `CliffSprayHeightSampler` defaulting to `syntheticHeightRaw`, selecting steep coastal sea-cliffs (`-3.0 m <= h <= +14.0 m`, local gradient `slope >= 0.38`, adjacent ocean/surf shelf `minNeighborH <= 2.0 m`), rejecting gentle sandy beaches, open deep ocean, and inland mountain ridges.
   - Computes uphill cliff normal `(upS, upU)` and along-cliff tangent `(tangS, tangU)` so rising `8–42 m` sea-spray curtains & surf spindrift bursts hug the surf line and lean gently upslope with wind.
   - Warm-frame `0`-probe cache (`cacheHit === true`), zero per-frame heap allocations, and strict O'Neill Option B glass window-strip exclusion (`isCliffSprayInOneillWindow`, supporting both even `6` and odd `3` band counts with `1.5%` mullion margin checked at both cell center and jittered anchor).

3. **Single-draw `shader-f16` + `f32` rising mist curtain & Mie scatter shader (`cliff-spray.wgsl`, `pass.ts`):**
   - Single instanced draw (`draw(6, visible)`), `shader-f16` (`csf16`/`csvec4`) + `f32` fallback, exact `cylinderCamRelPos(ds, du, baseH, frame.cameraRing.z, frame.ring.x)`, algebraic Henyey-Greenstein forward Mie scatter (`g = 0.56`) gilding backlit golden-hour plumes (`R > B`) vs cool misty silver-blue in shade (`B > R`), premultiplied alpha blending with WCAG-calm HDR clamp (`CLIFF_SPRAY_HDR_CAP = 0.36`), zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`, exact `0`-px `reducedMotion` freeze (`CLIFF_SPRAY_FROZEN_TIME_S = 17.4`), stale `#initToken` async init cancellation, and clean `destroy()`.
   - Shared `isSoftwareWebGpuAdapter(adapter)` guard in `pass.browser.test.ts` (`isSoftware ? 25.0 : 0.5` ms).

## Verification & Measurements

- `biome check packages/render/src/cliff-spray/`: **PASS** (`4` files, `0` issues).
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS** (`0` errors).
- `node tools/check/src/cli.ts`: **PASS** (`16/16` checks incl. `layers`, `determinism`, `wgsl`, `perf-now`, `exports`, `test-hygiene`).
- `@arcward/render` Node Vitest (`src/cliff-spray/pass.test.ts src/frame/passes.test.ts`): **PASS** (`2/2` files, `6/6` tests, `1.01 s`):
  - Warm-frame CPU pack (`measureBudget`, hoisted sampler): **`0.0273 ms` raw / `0.0273 ms` normalised (`factor=1.00`)**, well below the `0.15 ms` real budget.
  - Verified HiFi-TAA dynamic resolution coalesced viewport (`640×360`), `0`-probe warm-frame cache, steep sea-cliff selection (`slope >= 0.38`) vs gentle beach / inland cliff / open ocean rejection, O'Neill Option B window-strip exclusion (`even 6` & `odd 3` bands), `reducedMotion` freeze, and WGSL hygiene.
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/cliff-spray/pass.browser.test.ts`): **PASS** (`1/1` file, `3/3` tests, `83–201 ms`, `0` GPU validation errors):
  - **`gpu.cliff-spray 1080p high (f16=true, sw=false, drawn=38, calls=1): p50 = 0.0657–0.0766 ms, p95 = 0.4522–0.4625 ms (n=16)`** (standalone render-pass timing, well under `0.5 ms` hardware cap and `isSoftwareWebGpuAdapter`-guarded).
  - Verified `lastCoalesced === true`, backlit golden-hour forward scatter (`R > B`) vs shaded cool sea mist (`B > R`), live billowing motion vs exact `0`-px `reducedMotion` freeze (`+20 s`), O'Neill Option B Window Strip `0` draws / `0` changed pixels vs Land Strip active, high-altitude (`> 1400 m`) `0`-draw skip, and reversed-Z occlusion (`depth = 0.5`) `0` leak.
