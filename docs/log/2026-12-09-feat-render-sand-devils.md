# 2026-12-09 — Sunbaked Desert Dust Devils & Windblown Sand-Crest Veils (`?flags=sand-devils`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-sand-devils`
- **Scope:** Strictly 6 brand-new files inside `packages/render/src/sand-devils/**` + this log file (zero edits to `packages/core`, other render passes, or `pnpm-lock.yaml`).

## What was built

Added a flag-gated, auto-discovered WebGPU desert atmospheric life pass (`?flags=sand-devils`, order `306 = PASS_ORDER.atmosphere + 6`) rendering slender swirling terracotta-ochre helical dust-devil vortices and backlit windblown sand-crest veils across sunbaked midland basins and canyon plateaus:

1. **Deterministic Wrap-Safe Dry-Basin Placement & Per-Cell Cache (`packages/render/src/sand-devils/placement.ts`):**
   - Local wrap-safe `180 m` cell grid (`±6` cells = `~1,080 m` radius, seamless across `s = 0 / C` via `floorMod`/`wrapDeltaS`), injectable `SandHeightSampler` (defaulting to `syntheticHeightAt`, configurable via `setHeightSampler(...)`).
   - Warm-frame per-cell cache `(ring, seed, C, bands, ends, sampler, centerCellS, centerCellU)` performs `0` height probes when staying inside a `180 m` cell, with zero per-frame heap allocations (`SAND_DEVILS_MAX_INSTANCES = 64`, `48 B` per instance).
   - Strictly selects sun-warmed dry midland basins (`h ∈ [18 m, computeSandBasinCeilingM(ring)]`, capped at `680 m` and below climate snowline), excluding ocean, low beaches, alpine snow, and O'Neill Option B glass window strips (`isSandInOneillWindow` with `1.5%` mullion margin).
   - Strict `0`-draw fast-skip gate (`sandDevilsSkipReason`): `'inactive'`, `'airless'` (`density <= 0.02`), `'wrecked'` (`condition === 'wrecked'`), `'night'` (`daylight < 0.30` — convective dust devils require solar surface heating), and `'no-basins'`.
   - Places swirling dust-devil funnels (`58%`, `18–65 m` tall) and low windblown sand-crest veils (`42%`, `7–15 m` tall).
2. **Helical Vortex & Algebraic Mie Shader (`packages/render/src/sand-devils/sand-devils.wgsl`):**
   - Single instanced draw call (`draw(6, visible)`) of upright cylindrical-billboard quads using exact `CYLINDER_MATH_WGSL` (`cylinderCamRelPos`) and algebraic Henyey-Greenstein forward Mie scatter (`g = 0.56`, zero `pow()`, zero fragment derivatives, all `smoothstep(lo < hi)`).
   - Dual-harmonic ascending helical dust ribbons with ground-skirt flare, wind-lean shear, warm terracotta-ochre core, and sunlit backlit amber rim glow (`R > B`), plus drifting low translucent sand-crest streamers.
   - Premultiplied alpha blending (`one`, `one-minus-src-alpha`), WCAG-calm alpha cap (`<= 0.42`), `shader-f16` packed varyings (`enable f16;`) with automatic `f32` fallback, and exact `0`-px `prefers-reduced-motion` freeze (`SAND_DEVILS_FROZEN_TIME_S = 31.5`).
3. **Coalesced Render Pass (`packages/render/src/sand-devils/pass.ts`):**
   - Auto-discovered at unused order `306` (`PASS_ORDER.atmosphere + 6`, cleanly between `waterfalls` `305` and `alpine-spindrift` `307`).
   - Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport(pass, hifiCtx.targets?.internalWidth, hifiCtx.targets?.internalHeight, ctx.width, ctx.height)` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, never sampling writable depth, standalone `depthReadOnly: true` fallback).
   - Dirty-tracked uniform upload, stale async init guard, clean `destroy()`.
4. **Tests (`pass.test.ts` & `pass.browser.test.ts`):**
   - Node unit suite (`4/4` tests + `passes.test.ts` `2/2`): auto-discovery order `306`, WGSL invariants, fast-skips incl. `night`, midland basin `[18 m, ceilingM]` vs ocean/snow, wrap-safety across `s = 0 / C`, O'Neill Option B exclusion, HiFi-TAA `640×360` dynamic-resolution coalesced viewport, warm cache `0`-probe hit, and Rule-9 CPU budget.
   - Real Apple Metal 3 Chromium WebGPU suite (`3/3` tests): coalesced warm terracotta vortices (`R > B`, `lastCoalesced === true`, `1` draw), live helical swirling vs exact `0`-px `reducedMotion` freeze across `+15 s`, night (`daylight < 0.30`) `0`-draw skip, O'Neill Option B Window Strip `0` draws / `0` px vs Land Strip active, reversed-Z foreground occlusion `0` leak, `shader-f16` & `f32` compilation, and `1080p high` `timestamp-query` GPU timing with SwiftShader guard (`0` GPU errors).

## Measurements & Verification

- `node tools/check/src/cli.ts`: **PASS (`15/15` checks)**
- `biome check packages/render/src/sand-devils/`: **PASS (`4` files, `0` errors, `0` warnings)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/sand-devils/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 6/6 PASS**
  - `[sand-devils] CPU warm pack: ms=0.0228 normalised=0.0228 (factor=1.00)` (budget `< 0.25 ms`, `11×` headroom)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/sand-devils/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`191 ms`)**
  - `[sand-devils] gpu.sand-devils 1080p high (f16=true, sw=false, drawn=62, calls=1): p50=0.0411 ms p95=0.4622 ms (n=16)` (budget `< 0.05 ms` p50, `0` GPU validation errors, `0` leaked occlusion pixels, `0`-px `reducedMotion` freeze).
