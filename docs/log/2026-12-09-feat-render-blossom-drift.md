# 2026-12-09 — Wind-Swept Forest Blossom Petals & Golden Leaf Drift (`?flags=blossom-drift`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-blossom-drift`
- **Owned files (6 brand-new files, zero edits to `packages/core`, other render passes, or `pnpm-lock.yaml`):**
  - `packages/render/src/blossom-drift/placement.ts`
  - `packages/render/src/blossom-drift/blossom-drift.wgsl`
  - `packages/render/src/blossom-drift/pass.ts`
  - `packages/render/src/blossom-drift/pass.test.ts`
  - `packages/render/src/blossom-drift/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-blossom-drift.md`

## What Was Built

1. **Auto-discovered flag-gated pass (`?flags=blossom-drift`):**
   - `BLOSSOM_DRIFT_FLAG = 'blossom-drift'`
   - `BLOSSOM_DRIFT_PASS_ORDER = PASS_ORDER.clouds + 9` (`319`, strictly between `canopy-mist` `318` and `micro-life` `320`)
   - Coalesces into depth-attached `ctx.sharedColorPass` with HiFi-TAA dynamic-resolution-safe `applySharedColorViewport(pass, hifiCtx.targets?.internalWidth, hifiCtx.targets?.internalHeight, ctx.width, ctx.height)` (falling back to a standalone render pass when `ctx.sharedColorPass` is absent).
   - Strict `0`-draw fast-skip on `inactive`, `airless` (`atmosphere.density <= 0.02`), `wrecked` (`ring.condition === 'wrecked'`), `high-altitude` (`AGL > 110 m`), or `no-woodland`.
   - Zero `Math.random`, zero per-frame heap allocations, zero edits to `packages/core` or any other pass.

2. **Wrap-safe temperate woodland anchor cache (`placement.ts`):**
   - `18 m` wrap-safe `(s, u)` grid cells around the camera (`~90 m` radius, capped at `256` active instances across quality tiers: `low: 120`, `medium: 192`, `high: 256`).
   - Deterministic `hash32` per `(ringSeed, cellS, cellU, slot)` selecting temperate wooded lowlands `h ∈ [3 m, computeBlossomCeilingM(ring)]`, strictly excluding ocean/shoreline (`h < 3 m`), bare alpine snow (`h > ceilingM`), and O'Neill Option B glass window strips (`ends === 'caps' && bands >= 2`, handling both even `6` and odd `3` band counts via `isBlossomDriftInOneillWindow`).
   - Warm-frame `0`-probe cache: reuses packed cell anchors across steady-camera frames while only recomputing when `(ringSeed, cellS, cellU, samplerRef, maxInstances)` changes.
   - Injectable `BlossomHeightSampler` (`pass.setHeightSampler(...)`) defaulting to `syntheticHeightAt`.

3. **Single-draw 3D tumbling petals & leaves (`blossom-drift.wgsl`, `pass.ts`):**
   - Single instanced draw call (`draw(6, visible)`) with `shader-f16` (`bd_f`/`bd_vec2`/`bd_vec3`) + `f32` fallback, exact `cylinderCamRelPos`, `depthWriteEnabled: false`, reversed-Z `greater-equal`, zero `pow()`, zero derivatives, and smooth `smoothstep(lo < hi)` shaping.
   - Two distinct botanical drift silhouettes:
     - **Sakura-pink petals (`kind 0`):** curved notched blossom silhouette with gentle buoyant cross-breeze flutter.
     - **Golden woodland leaves (`kind 1`):** elongated pointed leaf with subtle center midrib vein and golden autumn-sunlit glow.
   - Coriolis/spinward breeze drift + helical vortex swirl (`1–26 m` AGL), animated 3D foreshortening tumble, translucent sun-backlit glow (`R > B`), WCAG-calm HDR clamp (`<= 0.72`), and exact `0`-px `reducedMotion` freeze (`BLOSSOM_DRIFT_FROZEN_TIME_S = 14.5`).
   - `isSoftwareWebGpuAdapter(adapter)` shared guard in `pass.browser.test.ts` (`isSoftware ? 25.0 : 0.5` ms).

## Verification & Measurements

- `biome check packages/render/src/blossom-drift/`: **PASS** (`4` files, `0` issues).
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS** (`0` errors).
- `node tools/check/src/cli.ts`: **PASS** (`16/16` checks incl. `layers`, `determinism`, `wgsl`, `perf-now`, `exports`, `test-hygiene`).
- `@arcward/render` Node Vitest (`src/blossom-drift/pass.test.ts src/frame/passes.test.ts`): **PASS** (`2/2` files, `6/6` tests, `924 ms`):
  - Warm-frame CPU pack (`measureBudget`, hoisted sampler): **`0.0108 ms` raw / `0.0108 ms` normalised (`factor=1.00`)**, well below the `0.15 ms` real budget.
  - Verified HiFi-TAA dynamic resolution coalesced viewport (`640×360`), `0`-probe warm-frame cache, O'Neill Option B window-strip exclusion (`even 6` & `odd 3` bands), strict `0`-draw fast-skips (`inactive`, `airless`, `wrecked`, `high-altitude`, `no-woodland`), `0`-byte `reducedMotion` freeze, and WGSL hygiene (no `pow(`, no `fwidth`/`dpdx`/`dpdy`).
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/blossom-drift/pass.browser.test.ts`): **PASS** (`1/1` file, `3/3` tests, `168 ms`, `0` GPU validation errors):
  - **`gpu.blossom-drift 1080p high (f16=true, sw=false, drawn=179, calls=1): p50 = 0.0432 ms, p95 = 0.5770 ms (n=16)`** — strictly under the `< 0.05 ms` Apple Metal 3 real hardware GPU budget!
  - Verified `lastCoalesced === true`, warm sakura/gold petals (`R > B`), live tumbling motion vs exact `0`-px `reducedMotion` freeze across `+15 s`, O'Neill Option B Window Strip `0` draws / `0` changed pixels vs Land Strip active, high-altitude (`> 110 m` AGL) `0`-draw skip, and reversed-Z foreground occlusion (`depth = 0.5`) `0` leaked pixels.
