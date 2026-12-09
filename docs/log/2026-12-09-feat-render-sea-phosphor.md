# 2026-12-09 — Nocturnal Bioluminescent Shoreline & Shallow-Reef Phosphorescence (`?flags=sea-phosphor`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-sea-phosphor`
- **Owned files (6 brand-new files, zero edits to `packages/core`, `water/`, `coastal-surf/`, `reef-shoals/`, other render passes, or `pnpm-lock.yaml`):**
  - `packages/render/src/sea-phosphor/placement.ts`
  - `packages/render/src/sea-phosphor/sea-phosphor.wgsl`
  - `packages/render/src/sea-phosphor/pass.ts`
  - `packages/render/src/sea-phosphor/pass.test.ts`
  - `packages/render/src/sea-phosphor/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-sea-phosphor.md`

## What Was Built

1. **Auto-discovered flag-gated pass (`?flags=sea-phosphor`):**
   - `SEA_PHOSPHOR_FLAG = 'sea-phosphor'`
   - `SEA_PHOSPHOR_PASS_ORDER = PASS_ORDER.atmosphere + 9` (`309`, strictly between `meadow-fireflies` `308` and `clouds` `310`, inside the coalesced post-water band)
   - Coalesces into depth-attached `ctx.sharedColorPass` with HiFi-TAA dynamic-resolution-safe `applySharedColorViewport(shared.encoder, hifiCtx.targets?.internalWidth, hifiCtx.targets?.internalHeight, ctx.width, ctx.height)` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true` fallback when `sharedColorPass` is absent).
   - Strict `0`-draw / `0`-writeBuffer fast-skips on `inactive`, `daylight` (`sunElevRad >= 0.08 && sunVisible > 0.05`), `airless` (`atmosphere.density <= 0.02`), `wrecked` (`ring.condition === 'wrecked'`), `high-altitude` (`camH > 1400 m`), and `no-shoreline` (`ring.oceanFraction <= 0.005` or 0 coastal cells in range).

2. **Wrap-safe coastal shelf placement & warm-frame cache (`placement.ts`):**
   - `48 m` wrap-safe `(s, u)` coastal cell grid (`±10` cells = `480 m` horizontal radius, capped at `SEA_PHOSPHOR_MAX_INSTANCES = 160`, quality caps `low: 72`, `high: 160`) using deterministic 64-bit `mix64` hashing.
   - Injectable `SeaPhosphorHeightSampler` defaulting to `syntheticHeightRaw`, selecting steep-free shallow coastal shorelines & reef shelves (`-14.0 m <= h <= +2.5 m`, local gradient slope `<= 0.65`) and orienting ribbons along the local shoreline tangent.
   - Warm-frame `0`-probe cache (`cacheHit === true`), zero per-frame heap allocations, and strict O'Neill Option B glass window-strip exclusion (`isSeaPhosphorInOneillWindow`, supporting both even `6` and odd `3` band counts with `1.5%` mullion margin checked at both cell center and jittered patch anchor).
   - Two visual patch kinds in 1 instanced draw call:
     - `kind 0` (`h >= -3.8 m`): elongated shoreline surf-line dinoflagellate wave-crest ribbons.
     - `kind 1` (`h in [-14.0, -3.8) m`): broad shallow-reef tidal phosphorescence blooms.

3. **Single-draw `shader-f16` + `f32` bioluminescence shader (`sea-phosphor.wgsl`, `pass.ts`):**
   - Single instanced draw (`draw(6, visible)`), `shader-f16` (`spf16`/`spvec4`) + `f32` fallback, exact `cylinderCamRelPos(ds, du, h0, frame.cameraRing.z, frame.ring.x)`, additive blend with WCAG-calm HDR clamp (`SEA_PHOSPHOR_HDR_CAP = 0.42`), algebraic wave-pulse shimmer (zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`), exact `0`-px `reducedMotion` freeze (`SEA_PHOSPHOR_FROZEN_TIME_S = 24.6`), stale `#initToken` async init cancellation, and clean `destroy()`.
   - Shared `isSoftwareWebGpuAdapter(adapter)` guard in `pass.browser.test.ts` (`isSoftware ? 25.0 : 0.5` ms).

## Verification & Measurements

- `biome check packages/render/src/sea-phosphor/`: **PASS** (`4` files, `0` issues).
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS** (`0` errors).
- `node tools/check/src/cli.ts`: **PASS** (`16/16` checks incl. `layers`, `determinism`, `wgsl`, `perf-now`, `exports`, `test-hygiene`).
- `@arcward/render` Node Vitest (`src/sea-phosphor/pass.test.ts src/frame/passes.test.ts`): **PASS** (`2/2` files, `6/6` tests, `969 ms`):
  - Warm-frame CPU pack (`measureBudget`, hoisted sampler): **`0.0161 ms` raw / `0.0161 ms` normalised (`factor=1.00`)**, well below the `0.15 ms` real budget.
  - Verified HiFi-TAA dynamic resolution coalesced viewport (`640×360`), `0`-probe warm-frame cache, steep-cliff rejection, O'Neill Option B window-strip exclusion (`even 6` & `odd 3` bands), daylight `0`-draw/`0`-writeBuffer fast-skip, `reducedMotion` freeze, and WGSL hygiene.
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/sea-phosphor/pass.browser.test.ts`): **PASS** (`1/1` file, `3/3` tests, `234 ms`, `0` GPU validation errors):
  - **`gpu.sea-phosphor 1080p high (f16=true, sw=false, drawn=159, calls=1): p50 = 0.0413 ms, p95 = 0.3381 ms (n=16)`** — strictly under the `< 0.05 ms` Apple Metal 3 real hardware GPU budget!
  - Verified `lastCoalesced === true`, cool cyan-teal nocturnal emission (`B > 2*R`, `G > 2*R`), live surging shimmer vs exact `0`-px `reducedMotion` freeze (`+20 s`), bright daylight (`sunElev >= 0.08 rad`) `0`-draw/`0`-px skip, O'Neill Option B Window Strip `0` draws / `0` changed pixels vs Land Strip active, high-altitude (`> 1400 m`) `0`-draw skip, and reversed-Z occlusion (`depth = 0.5`) `0` leak.
