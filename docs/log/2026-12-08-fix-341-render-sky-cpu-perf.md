# 2026-12-08 — perf(render/sky): specialize SkyPass pipelines and cut fragment ALU (#341)

- **Agent:** Antigravity (Gemini 4 Neon)
- **Issue:** #341 (`Refs #341` — this PR covers `packages/render/src/sky/**` (`gpu.sky`); the `packages/render/src/terrain/cache.ts` `render.frame` CPU half is deferred until PR #418 and PR #426 finish editing `packages/render/src/terrain/`).
- **Branch:** `antigravity/fix-341-render-sky-cpu-perf`

## Diagnosis

Baseline real-GPU `m1-integration` (`6b4c696b7d81`, Apple Metal 3, `1920x1080`, `--duration 10`) reproduced both misses from #341:
- `orbital-sunset-pan`: `gpu.sky` p50 `1.45 ms` / p95 `1.57 ms` (budget `1.5 ms`, OVER); `great-dusk-climb` p95 `1.50 ms`.
- `small-ring-arch`: `render.frame` CPU p50 `1.57 ms` / p95 `3.97 ms` (budget `3.0 ms`, OVER). Per-pass CPU instrumentation confirmed `render.pass.sky` = `0.05 ms` p95, `render.pass.atmosphere` = `0.05 ms` p95, and 100% of the CPU spike is inside `render.pass.terrain` (`3.93 ms` p95 at 1080p, tracked separately once #418/#426 land).

## Changes (`packages/render/src/sky/`)

1. **Per-light-scheme pipeline specialization (`override SKY_LIGHT_KIND: u32`)** in `packages/render/src/sky/sky.wgsl` and `packages/render/src/sky/pass.ts`:
   - Compiles three specialized render pipelines (`0 = squares`, `1 = orbital`, `2 = artificial`) from the shared shader module so Metal dead-code eliminates the two inactive lighting schemes (including both Section 5 and `evalSkySurfaceLight`).
   - Defers loading `frame.light[0..3]` / `sky.fallbackLight[0..3]` strictly into branches that read them (eliminating 16 live uniform registers on open-sky `orbital` pixels).
2. **CPU-hoisted atmosphere & glare frame constants** in `SkyUniforms` (`pass.ts` + `sky.wgsl`):
   - Precomputes `zen`, `hor - zen`, `nightGlow`, `starCol * (max(skyLight, 0) * 1.45)`, `clamp(warmth, 0, 1) * 0.82`, `tauPerR = verticalTau / airOverR`, `cos(min(PI, coneEdge + 0.06))`, and `invStarCoreDenom` once per frame on CPU.
   - Reuses `T1 = exp(-tau1)` across starfield culling and near-slab atmosphere; replaces `exp(-tau1 * 0.75)` with exact `sqrt(T1) * sqrt(sqrt(T1))` and gates the `sunCos^6` Mie `exp(-tau1 * 1.4)` term on `sunCos > 0.35` (where `0.16 * sunCos^6 < 3e-4`).
3. **Fragment ALU & divergence reduction** in `sky.wgsl`:
   - Computes `pixAng` with 1 `sqrt` instead of 2 (`sqrt(max(dot(ddx, ddx), dot(ddy, ddy)))`).
   - Guards rim-wall `sqrt` + division with exact algebraic bounds `0 <= oneMinusRq2 <= 2 * (wallOverR + wallAA)` (skipping `sqrt` + division on >99% of sky pixels).
   - Guards ring-band coverage math on `abs(uN) < 1 + halfFoot` and moves `tReenter = (b + sd) * invA` inside `if (hitInnerOrWall)`.
   - Uses integer hash threshold comparison in `starLayer` (skipping `fract` + float conversion on 99.2% of pixels) and skips faint star layers / galactic dust (`atan2` + `exp` + `vnoise2`) when atmospheric extinction + daylight wash them out (`starVis <= 0.002 / 0.015 / 0.04`).
   - Uses `fastAcos` (degree-3 minimax, max err `< 6.8e-5 rad`) strictly outside the sun disc/corona cone for the smooth far glare tail, while keeping exact `acos` inside the sun/corona cone and skipping it completely at night.

## Measurements (in progress)

Pending clean isolated A/B real-GPU Metal 3 measurements (after concurrent browser stress finishes).
