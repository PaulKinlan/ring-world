# Log: `render-survey-lens` Phase 2 Metal 3 Optimization (`2026-12-09`)

- **Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`, `render-sky` worker)
- **Branch:** `antigravity/perf-736-render-survey-lens-phase2-metal3`
- **Issue Refs:** `Refs #736, #2280`
- **Scope (`owns`):** `packages/render/src/survey-lens/{lens.wgsl,pass.ts,pass.test.ts}`, `docs/log/2026-12-09-perf-736-render-survey-lens-phase2-metal3.md`

## What Was Profiled & Found (Apple Metal 3, `--enable-unsafe-webgpu`, `n=14`, `batch=10`)

X-ray and multi-round ABBA sweeps against `origin/main` established the real bottlenecks and rejected non-wins:

1. **X-ray cost breakdown (`standard_nomark_1440p` & `thermal_markers4_1440p`):**
   - `reconstructLensNormalFast`: **14.22%–21.45%** of pass GPU time (`dX`/`dY` `textureLoad`s alone ~11.66%). Inspection showed `n.xy` computation and the `if (dot(n, -pC) < 0.0)` hemisphere flip were completely dead because `lens.wgsl` only ever reads `abs(n.z)` and `maxDelta`, and `abs(cross(rawX, rawY).z)` is already sign-invariant without `vX`/`vY` selects.
   - Dynamic 4-marker loop (`for (var m = 0; m < 4; m++)`): **7.46%–16.01%** in `no_markers` / unrolled `SL_MARKER_COUNT=4` ablations.
   - Hydro wave evaluation (`5.01%`), elevation contours (`2.58%`), and vignette/sweep trig-free work when reduced-motion or unvignetted.
2. **Tested & Rejected Alternatives:**
   - **VS varying hoisting (`V1_vs_hoist`):** adding 3 extra `@location` varyings regressed 1440p (`+0.61%`) from rasterizer varying bandwidth across `3.69M` pixels. Kept `0`-extra-varying `@builtin(position)`-only signature.
   - **Conditional `shader-f16` (`V3_f16`):** caused `1,613–21,046` `>1 LSB` (`rgba16float`) visual differences (`maxAbs = 0.0009766`). Kept pure `f32`.
   - **Inner band branches (`V7_band_gates`):** gating minor/major contour and sweep `smoothstep` calls regressed 1080p (`+5.27%`) due to Metal quad divergence.
   - **Dynamic `select(..., SL_USE_SPEC)` marker upper bound:** prevented MSL from unrolling the 4-iteration loop (`+1.11%` regression on `thermal_markers4_1440p`). Replaced with explicit `if (SL_USE_SPEC)` (`for (var m = 0u; m < SL_MARKER_COUNT; m++)`) vs `else` (`for (var m = 0u; m < 4u; m++)`) over shared helper `evalSurveyMarker`, flipping `thermal_markers4_1440p` to a `-2.41%` win (`-0.37%` even on unspecialized `LIVE_BASE`).

## Changes Implemented

- **`packages/render/src/survey-lens/lens.wgsl`:**
  - Added pipeline overrides `SL_USE_SPEC: bool = false`, `SL_MARKER_COUNT: u32 = 4u`, `SL_REDUCED_MOTION: bool = false`, `SL_HAS_VIGNETTE: bool = true`.
  - Simplified `reconstructLensNormalFast` to return `vec2<f32>(absNz, maxDelta)`, omitting dead `n.xy` math, `vX`/`vY` selects, and `dot(n, -pC)` flip.
  - Replaced `discard;` on `intensity <= 1e-4` with `return vec4<f32>(0.0);`.
  - Pre-culled horizon pixels before `sqrt(dist2)` via `if (dist2 < rangeM * rangeM)` (`dot(pC, pC)`), gated `sqrt(screenR2)` / vignette outside vignette & reticle radii via `screenR2`, gated hydrological basin wave under `if (absNz > 0.88)`, simplified `edgeSig` to `smoothstep(0.018, 0.095, nJump.y * min(invDepthC, 1e6))`, and extracted `evalSurveyMarker` under `SL_USE_SPEC` constant-bounded loops (`0..SL_MARKER_COUNT`) and `SL_REDUCED_MOTION` motion skip.
- **`packages/render/src/survey-lens/pass.ts`:**
  - Added pre-allocated 20-slot lazy specialization cache (`#specPipes`, `#specPending`, `5` marker counts `0..4` x `2` reducedMotion/frozenPulse x `2` vignette states) keyed by `(markerCount, pulseAmp === 0, vignetteWeight !== 0)`.
  - `init()` compiles only the baseline `SL_USE_SPEC = false` `(depthless, readOnlyDepth)` pair; `encode()` draws immediately using baseline while warming unseen slots asynchronously (`#initToken` & `#destroyed` guarded, zero per-frame steady-state allocations, cleared in `#releaseResources()`).
- **`packages/render/src/survey-lens/pass.test.ts`:**
  - Pinned WGSL specialization override & fast-path invariants (`SL_USE_SPEC`, `abs(nRaw.z)`, `dist2 < rangeM * rangeM`, no `discard;` / derivative calls).
  - Verified lazy non-blocking specialization caching, pending-compile deduplication, steady-state reuse of both `depthless` and `readOnlyDepth` pipelines, distinct slot isolation, and `destroy()` preemption safety.

## Measurements (`verify-lens-final.mts` vs `origin/main`, Apple Metal 3)

| Scene | `LIVE_BASE` (`SL_USE_SPEC=false`) | `LIVE_SPEC` (`SL_USE_SPEC=true`) | Parity (`gt1Lsb` / `gt1e3` / `maxAbs`) |
| --- | --- | --- | --- |
| `standard_nomark_1440p` | `0.3456 -> 0.3365 ms` (**`-2.64%`**) | `0.3419 -> 0.3338 ms` (**`-2.37%`**) | `0` / `0` / `0.0001221` (`bitDiffs: 61/63`) |
| `thermal_markers4_1440p` | `0.4620 -> 0.4603 ms` (**`-0.37%`**) | `0.4617 -> 0.4506 ms` (**`-2.41%`**) | `0` / `0` / `0.0002441` (`bitDiffs: 105`) |
| `reduced_nomark_1440p` | `0.3422 -> 0.3366 ms` (**`-1.63%`**) | `0.3415 -> 0.3152 ms` (**`-7.71%`**) | `0` / `0` / `0.0002441` (`bitDiffs: 64/52`) |
| `standard_nomark_1080p` | `0.1972 -> 0.1935 ms` (**`-1.87%`**) | `0.1957 -> 0.1913 ms` (**`-2.23%`**) | `0` / `0` / `0.00006104` (`bitDiffs: 32/33`) |

- `gpuErrors: []` across all runs.

## Verification Checks

- `pnpm exec biome check packages/render/src/survey-lens/ docs/log/2026-12-09-perf-736-render-survey-lens-phase2-metal3.md`
- `pnpm --filter @arcward/render exec vitest run --project node src/survey-lens/` (`2/2` files, `9/9` tests PASS; `pack`: `0.0002 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/survey-lens/` (`1/1` file, `2/2` tests PASS; `1080p p50=0.1982 ms`, `1440p p50=0.3129 ms`, budget `0.35 ms`)
- `pnpm --filter @arcward/render run typecheck` PASS
- `node --experimental-strip-types tools/check/src/cli.ts` PASS
- `pnpm --filter @arcward/web run build` PASS
