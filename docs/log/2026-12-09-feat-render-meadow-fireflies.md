# 2026-12-09 — Twilight Meadow Fireflies & Daytime Sunlit Butterflies / Pollen Drift (`?flags=meadow-fireflies`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-meadow-fireflies`
- **Scope:** Strictly 6 brand-new files inside `packages/render/src/meadow-fireflies/**` + this log file (zero edits to `packages/core`, other render passes, or `pnpm-lock.yaml`).

## What was built

Added a flag-gated, auto-discovered living-world micro-fauna render pass (`?flags=meadow-fireflies`, order `308 = PASS_ORDER.atmosphere + 8`) that populates low-altitude meadows and forest edges with bioluminescent fireflies at twilight/night and sunlit fluttering butterflies & pollen motes by day:

1. **Deterministic Wrap-Safe Meadow Placement & Per-Cell Cache (`packages/render/src/meadow-fireflies/placement.ts`):**
   - Local wrap-safe `16 m` cell grid (`±5` cells = `~84 m` radius around camera, seamless across `s = 0 / C` via `floorMod` / `wrapDeltaS`) supporting pluggable world generators via injectable `MeadowHeightSampler` (defaulting to `syntheticHeightAt`, configurable via `setHeightSampler(...)`).
   - Warm-frame per-cell cache `(ring, seed, C, bands, ends, sampler, centerCellS, centerCellU)` performs `0` height probes when staying inside a `16 m` cell, with zero per-frame heap allocations (`createMeadowFirefliesScratch`, `MEADOW_FIREFLIES_MAX_INSTANCES = 192`, `48 B` per instance).
   - Strictly excludes ocean/surf (`h <= 1.5 m`), bare alpine snow peaks (`h >= computeMeadowSnowlineM(ring)`), and O'Neill Option B transparent glass window strips (`isMeadowInOneillWindow` with `1.5%` mullion margin).
   - Strict `0`-draw fast-skip gate (`meadowFirefliesSkipReason`): `'inactive'`, `'airless'` (`atmosphere.density <= 0.02`), `'wrecked'` (`condition === 'wrecked'`), `'high-altitude'` (`AGL > 140 m` or `< -15 m`), and `'no-meadow'`.
   - Smooth day/night crossfade (`computeMeadowDaylight`, `computeFireflyGain`, `computeDayFloraGain`): twilight/night (`daylight < 0.45`) activates warm staggered `0.4–1.1 Hz` bioluminescent fireflies (`0.8–10 m` AGL); daytime (`daylight >= 0.45`) activates sunlit fluttering butterflies (`1.0–12 m` AGL, `2.8–5.2 Hz` wingbeat) and golden drifting pollen motes (`1.2–16 m` AGL).
2. **Unified Premultiplied Micro-Fauna Shader (`packages/render/src/meadow-fireflies/meadow-fireflies.wgsl`):**
   - Single instanced draw call (`draw(6, visible)`) using exact `CYLINDER_MATH_WGSL` (`cylinderCamRelPos`) and camera basis extracted directly from `frame.viewProj`.
   - Premultiplied alpha blending (`one`, `one-minus-src-alpha`) lets twilight fireflies glow additively (`R > B, G > B`, WCAG-calm HDR cap `<= 0.85`) while sunlit daytime butterflies read crisply in gold/ivory/azure over both bright skies and green meadows.
   - Automatic `shader-f16` packed varyings (`enable f16;`) with `f32` fallback, zero `pow()`, zero fragment derivatives, all `smoothstep(lo < hi)`, and exact `0`-px `prefers-reduced-motion` freeze (`MEADOW_FIREFLIES_FROZEN_TIME_S = 18.25`).
3. **Coalesced Render Pass (`packages/render/src/meadow-fireflies/pass.ts`):**
   - Auto-discovered at unused order `308` (`PASS_ORDER.atmosphere + 8`, between `alpine-spindrift` `307` and `clouds` `310`).
   - Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport(pass, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, never sampling writable depth, standalone `depthReadOnly: true` fallback).
   - Dirty-tracked uniform upload, stale async init guard, clean `destroy()`.
4. **Tests (`pass.test.ts` & `pass.browser.test.ts`):**
   - Node unit suite (`5/5` tests): auto-discovery, WGSL invariants, fast-skips, day/night crossfade, wrap-safety across `s = 0 / C`, ocean/snowline/Option B window-strip exclusion, HiFi-TAA `640×360` dynamic-resolution coalesced viewport, warm cache `0`-probe hit, and Rule-9 CPU budget.
   - Real Apple Metal 3 Chromium WebGPU suite (`3/3` tests): twilight fireflies (`R > B, G > B`) vs daytime butterflies/pollen coalesced in `1` draw, live motion vs exact `0`-px `reducedMotion` freeze across `+15 s`, O'Neill Option B Window Strip `0` draws / `0` px vs Land Strip active, high-altitude `> 140 m` `0`-draw skip, reversed-Z foreground occlusion `0` leak, `shader-f16` & `f32` compilation, and `1080p high` `timestamp-query` GPU timing with SwiftShader software-adapter guard (`0` GPU errors).

## Measurements & Verification

- `node tools/check/src/cli.ts`: **PASS (`15/15` checks)**
- `biome check packages/render/src/meadow-fireflies/`: **PASS (`4` files, `0` errors, `0` warnings)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/meadow-fireflies/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 7/7 PASS**
  - `[meadow-fireflies] CPU warm pack: ms=0.0165 normalised=0.0165 (factor=1.00)` (budget `< 0.25 ms`, `15×` headroom)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/meadow-fireflies/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`80 ms`)**
  - `[meadow-fireflies] gpu.meadow-fireflies 1080p high (f16=true, sw=false, drawn=81, calls=1): p50=0.0270 ms p95=0.3741 ms (n=16)` (budget `< 0.05 ms` p50, `0` GPU validation errors, `0` leaked occlusion pixels, `0`-px `reducedMotion` freeze).
