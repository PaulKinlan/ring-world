# 2026-12-14 — Closed-cylinder `hifi-sky`, `atmo-hifi-apply`, and `habitat-lights`/`cylinder-cityglow` optimization (`#6262`)

- **Issue:** `#6262` (`Closes #6262`)
- **Contributor:** `[antigravity render-sky]`
- **Branch:** `antigravity/perf-6262-cylinder-sky-lights-budget`
- **Upstream log:** `docs/log/2026-12-14-perf-5945-cylinder-gpu-measure.md` (`#5945`)
- **Design & budgets:** `docs/design/36-oneill-cylinders.md`, `docs/design/34-rendering-pipeline.md`, `packages/core/src/budgets.ts` (`CYLINDER_GPU_BUDGETS_MS`, `cylinderFrameGpuBudgetsMs`)

## Scope & Owned Files

- `packages/render/src/atmosphere-hifi/**` (`tiers.ts`, `pass.ts`, `apply-pass.ts`, `apply.wgsl`, `hifi-sky-pass.ts`, `hifi-sky-pipelines.ts`, `hifi-sky.wgsl`, `guards.test.ts`, `lifecycle.test.ts`)
- `packages/render/src/sky/**` (`oneill.ts`, `oneill-band-wgsl.ts`, `cylinder-sources.ts`, `cylinder-sources.test.ts`)
- `packages/render/src/habitat-lights/**` (`pass.ts`, `pass.test.ts`)
- `packages/render/src/cylinder-cityglow/**` (`cylinder-cityglow.wgsl`)
- `docs/log/2026-12-14-perf-6262-cylinder-sky-lights-budget.md`

## Initial Diagnosis (from `#5945` baselines + shader/CPU analysis)

1. **`habitat-lights` (`order 292`) and `cylinder-cityglow` (`order 355`) activating at `?t=0.5`:**
   - **Cross-package clock mismatch (filed as `#6268`):** On `/r/glasshouse?cylinder=banded-cylinder|deep-cylinder&t=0.5&flags=oneill-cylinder,cylinder-light-sources`, `glasshouse` uses an `orbital` light scheme (`phase = 0.244 rad`). `timeForT` (`apps/web/src/world.ts`) solves `t=0.5` via `timeForDayFraction` (orbital scheme noon) rather than the active `cylinder-light-sources` clock (`frameDayFractionAt`), putting `cylinderSourceDayFraction` at `0.9167` (`banded@1707`) and `0.0` (`deep@0`) — midnight for the cylinder sources (`sunVisible = 0`, `skyLight = 0.02`).
   - **In-package daylight skip gap (`habitat-lights`):** Unlike `cylinder-cityglow` (which gates on `Math.max(sunVis, skyLight * 0.92)`), `habitat-lights` only checked local beam `sunVisible` and ignored interior `skyLight` on closed cylinders (`ends === 'caps'`), failing to fast-skip when a closed-cylinder camera stands over a window strip or strip seam during bright interior daylight.
   - **In-package coalescing & shader cost (`cylinder-cityglow`):** Tightening `cylinder-cityglow.wgsl` night-pass math (pre-gating hull/axis/cap masks, skipping `sin` + two `exp2` evaluations outside the axis core, and tightening end-cap radial cutoffs) and enabling read-only depth Early-Z on its `atmo-hifi-apply` coalescing host lowers GPU cost on nocturnal/shadowed closed cylinders.
2. **`gpu.atmo-hifi-apply` on `deep-hero-farland` (`1.38 ms` p50 / `2.36 ms` p95 vs `0.50 ms` `atmosphere` budget):**
   - `AtmosphereHifiApplyPass` opened standalone passes without `depthReadOnly: true`, losing `HIFI_APPLY_HW_DEPTH` Early-Z rejection on sky (`depth == 0`) pixels and forcing depthless pipelines on downstream coalesced passes (`clouds`, `cylinder-cityglow`) whenever `habitat-lights` (`order 292`) skipped.
   - On closed cylinders (`airThicknessM = min(30 km, R)` -> `airOverR = 1.0`), upward/farland rays exceed `nearParams.x` (`minExit`) and exit the near-field fast path (`apply.wgsl`) into the full solver (`hifiNearCoveredDist`, `hifiEvalNearAerial` with `skyViewTex` reads, unspecialized `lightSampleAtVec4x4`, and `skyFarAtmosphere`), even though `hypot(2.2 * R, widthM)` lies completely inside `froxelMaxDistM` (`220–260 km`).
3. **`gpu.hifi-sky` (`0.62-1.21 ms` laptop / `2.11-3.33 ms` hero, `banded-hero-endcap = 3.33 ms` vs `0.50/0.60 ms` budget):**
   - On unbanded closed cylinders (`deep-cylinder`), `evalOneillWindowBand` was still compiled behind a runtime `bandPairs >= 0.5` check, inflating VGPR usage; on `banded-cylinder`, land and window strips shared mirror-raytrace live ranges.
   - Per-pixel `cylSkySurfaceLight` / `windowMirrorStateWgsl` / `cylLampLevel` recomputed frame-constant mirror kinematics (`open`, `tilt`, `sinTilt`, `cosTilt`, `lampLevel`, `skyLight`, `warmth`) and ran multi-strip loops (`HSKY_CYL_SOURCES = 1`) instead of CPU-prepacked frame constants + O(1) nearest-patch symmetry (`cylWindowCoverageNearest`).
   - `hskyFsGeneral` always ran the barrel quadratic intersection (`disc` `sqrt` + `tRing`) before testing whether a ray hit the interior closed end-cap (`wallNum >= 2 * capAA`), `shadeOneillEndCap` (`SKY_ENDCAP_WGSL`) evaluated 8 scalar hashes and trig calls despite already having `wqx, wqz, capRq`, and `hskyEvalStar` ran angular glare math even over opaque interior cylinder walls/endcaps when `HSKY_CYL_SOURCES != 0`.

## Changes Implemented

1. **`habitat-lights` closed-cylinder daylight skip (`packages/render/src/habitat-lights/pass.ts`, `pass.test.ts`):**
   - When `ring.ends === 'caps'` (without `debugOverride`), compute `sunVis = Math.max(rawSunVis, skyLight * 0.92)` so closed cylinders fast-skip with `0` draws during interior daylight even over window strips or strip seams where local beam `sunVisible` is `0`. Open rings (`ends === 'rim'`) preserve raw `sunVisible`.
2. **`cylinder-cityglow` shader tightening (`packages/render/src/cylinder-cityglow/cylinder-cityglow.wgsl`):**
   - Pre-gated `mayHull`, `mayAxis`, and `mayCap` before beacon setup/HDR clamping, skipped `sin` + two `exp2` calls when `d2 >= 0.08` while preserving `min(d2LogF * 4800.0, 40.0)`, and tightened end-cap beacon radial cutoff (`rho2 < 0.09` -> `rho2 < 0.024`).
3. **`sky` shared precomputed helpers (`packages/render/src/sky/{cylinder-sources.ts,oneill.ts,oneill-band-wgsl.ts}`, `cylinder-sources.test.ts`):**
   - Added `CYLINDER_PRECOMPUTED_FLOATS = 8` and `packCylinderSourcePrecomputed(...)` (zero-allocation frame-constant packing of `[tiltRad, open, sinTilt, cosTilt, lampLevel, skyLight, warmth, mirrorHalfW]`), plus O(1) `cylSkySurfaceLightPre(...)` in `CYLINDER_SOURCES_SKY_WGSL`.
   - Vectorized `oneillNoise2` to SIMD `vec4<u32>` hashes, factored `shadeOneillEndCapTrig` using Chebyshev `sin3`/`sin9` + `exp2` (keeping `shadeOneillEndCap` intact), and extracted split `ONEILL_BAND_STRIP_WGSL` (`evalOneillLandBand` with zero mirror trig/raytrace + `evalOneillWindowStrip` with closed-mirror early skip and precomputed half-width).
4. **`HifiSkyPass` & `hifi-sky.wgsl` specialization and geometry fast paths (`packages/render/src/atmosphere-hifi/{hifi-sky-pass.ts,hifi-sky-pipelines.ts,hifi-sky.wgsl,guards.test.ts}`):**
   - Appended `cylPre0`/`cylPre1` (`336 B` uniform upload only when `cylMode !== 0`; `cylMode === 0` remains `256 B`).
   - Added `HSKY_HAS_BANDS` and `HSKY_FULL_CYL_AIR` pipeline specializations in `hifi-sky-pipelines.ts` (omitted when false so existing `debugRing()` init constants remain unchanged).
   - Added early interior closed end-cap acceptance (`wallNum >= 2.0 * capAA`) before barrel quadratic `sqrt(disc)`, direct `(cp, sp)` vector normalization in `hskyShadeEndCap` (skipping `hifiFastAtan2` completely on lamp-only/dark cylinders), `exp2`-based `hskyFarAtmos`, split land vs window strip paths, O(1) `cylSkySurfaceLightPre` + `sky.cylPre1.x` lamp level, and skipping external star glare on opaque closed-cylinder bulkheads.
5. **`AtmosphereHifiPass` & `AtmosphereHifiApplyPass` specialization + standalone Early-Z (`packages/render/src/atmosphere-hifi/{tiers.ts,pass.ts,apply-pass.ts,apply.wgsl,lifecycle.test.ts,guards.test.ts}`):**
   - Exposed `lightKind` on `HifiAtmosphereResources`; added `HIFI_APPLY_CYL_SOURCES`, `HIFI_APPLY_FULL_CYL_AIR`, and `HIFI_APPLY_WITHIN_FROXEL` (active when `fullCylAir` and `Math.hypot(2.2 * R, ring.widthM) <= res.froxelMaxDistM * 0.9`, dead-code-eliminating `hifiEvalNearAerial` and `skyViewTex` lookups on bounded closed cylinders) plus `exp2`-based `hifiApplyFastFarAtmos`.
   - In `apply.wgsl` `vs()`, raised upward air-coverage `exitFactor = 1.0` (`clampedH = max(u.cam0.w, 0.0)`) under `HIFI_APPLY_FULL_CYL_AIR` since full-air cylinder rays stay inside the air volume and `m2` begins past `hifiNearCoveredDist`, doubling upward rays handled by the fast froxel path.
   - When standalone (`!sharedColorPass`) with `ctx.depthView` present, `AtmosphereHifiApplyPass` opens `#passDescRoDepth` (`depthReadOnly: true`, `HIFI_APPLY_HW_DEPTH = 1`), preserving hardware Early-Z sky rejection and downstream `ro-depth` coalescing (`clouds`, `cylinder-cityglow`) even when `habitat-lights` skips; writable-depth `sharedColorPass` continues to open depthless standalone. Measured A/B on Metal 3 showed standalone `#passDescRoDepth` saves `-0.84` to `-0.87 ms` p50 on full-frame endcap passes (`banded-hero-endcap` `1.922 -> 1.054 ms`, `deep-hero-endcap` `1.898 -> 1.062 ms`).

## Live Apple Metal 3 Hardware Verification (`apple · metal-3`, `shader-f16=true`, `errors=0`)

### 1. Isolated Non-Overlapped Active-Clock Benchmark (`boostClock()`, 1 pass/submit, `origin/main` vs `HEAD`)

On macOS Metal 3, full-frame 60 Hz multi-pass `tools/bench` timestamps combine idle-DVFS downclocking (~3.7x+ on light scenes) and TBDR coalesced pass ranges (e.g. `atmo-hifi-apply` coalesced with `waterfalls, clouds, cylinder-cityglow`). Active-clock single-pass isolation (`boostClock()`, `40` samples/cell after `40` warmup frames, zero GPU/page errors) measures the true un-coalesced hardware cost per pass against `CYLINDER_GPU_BUDGETS_MS`:

| Scenario (`quality`, resolution) | Pass | `origin/main` p50 | `HEAD` p50 | Delta | `#5945` Budget | Status |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `deep-hero-fullsky-day` (`2560x1440`, 100% sky) | `gpu.hifi-sky` | `0.622 ms` | **`0.499 ms`** | **`-19.9%`** | `<= 0.60 ms` | **PASS** |
| `deep-hero-fullsky-night` (`2560x1440`, 100% sky) | `gpu.hifi-sky` | `0.643 ms` | **`0.494 ms`** | **`-23.1%`** | `<= 0.60 ms` | **PASS** |
| `deep-hero-endcap-day` (`2560x1440`, 48% sky) | `gpu.hifi-sky` | `0.325 ms` | **`0.285 ms`** | **`-12.3%`** | `<= 0.60 ms` | **PASS** |
| `deep-hero-endcap-night` (`2560x1440`, 48% sky) | `gpu.hifi-sky` | `0.397 ms` | **`0.289 ms`** | **`-27.4%`** | `<= 0.60 ms` | **PASS** |
| `banded-hero-fullsky-day` (`2560x1440`, 100% sky) | `gpu.hifi-sky` | `0.544 ms` | **`0.494 ms`** | **`-9.2%`** | `<= 0.60 ms` | **PASS** |
| `banded-hero-fullsky-night` (`2560x1440`, 100% sky) | `gpu.hifi-sky` | `0.559 ms` | **`0.508 ms`** | **`-9.1%`** | `<= 0.60 ms` | **PASS** |
| `banded-hero-endcap-day` (`2560x1440`, 48% sky) | `gpu.hifi-sky` | `0.317 ms` | **`0.294 ms`** | **`-7.3%`** | `<= 0.60 ms` | **PASS** |
| `deep-laptop-endcap-day` (`1440x810`, 48% sky) | `gpu.hifi-sky` | `0.122 ms` | **`0.103 ms`** | **`-15.6%`** | `<= 0.50 ms` | **PASS** |
| `deep-laptop-endcap-night` (`1440x810`, 48% sky) | `gpu.hifi-sky` | `0.125 ms` | **`0.103 ms`** | **`-17.4%`** | `<= 0.50 ms` | **PASS** |
| `banded-laptop-endcap-night` (`1440x810`, 48% sky) | `gpu.hifi-sky` | `0.118 ms` | **`0.103 ms`** | **`-12.9%`** | `<= 0.50 ms` | **PASS** |
| `deep-hero-farland-day` (`2560x1440`, 85% terrain) | `gpu.atmo-hifi-apply` | `0.214 ms` | **`0.154 ms`** | **`-28.2%`** | `<= 0.50 ms` | **PASS** |
| `deep-hero-farland-night` (`2560x1440`, 85% terrain) | `gpu.atmo-hifi-apply` | `0.221 ms` | **`0.144 ms`** | **`-34.9%`** | `<= 0.50 ms` | **PASS** |
| `deep-laptop-farland-day` (`1440x810`, 85% terrain) | `gpu.atmo-hifi-apply` | `0.081 ms` | **`0.055 ms`** | **`-32.2%`** | `<= 0.40 ms` | **PASS** |
| `deep-laptop-farland-night` (`1440x810`, 85% terrain) | `gpu.atmo-hifi-apply` | `0.078 ms` | **`0.054 ms`** | **`-31.0%`** | `<= 0.40 ms` | **PASS** |
| `banded-hero-farland-day` (`2560x1440`, 85% terrain) | `gpu.atmo-hifi-apply` | `0.225 ms` | **`0.192 ms`** | **`-14.7%`** | `<= 0.50 ms` | **PASS** |
| `banded-hero-farland-night` (`2560x1440`, 85% terrain) | `gpu.atmo-hifi-apply` | `0.226 ms` | **`0.189 ms`** | **`-16.6%`** | `<= 0.50 ms` | **PASS** |
| `banded-laptop-farland-day` (`1440x810`, 85% terrain) | `gpu.atmo-hifi-apply` | `0.080 ms` | **`0.068 ms`** | **`-14.8%`** | `<= 0.40 ms` | **PASS** |
| `banded-laptop-farland-night` (`1440x810`, 85% terrain) | `gpu.atmo-hifi-apply` | `0.080 ms` | **`0.066 ms`** | **`-18.1%`** | `<= 0.40 ms` | **PASS** |
| `deep-hero-endcap-night` (`2560x1440`) | `gpu.cylinder-cityglow` | `0.230 ms` | **`0.205 ms`** | **`-10.8%`** | `<= 0.40 ms` | **PASS** |
| `banded/deep` night (`51–168` visible lights) | `gpu.habitat-lights` | — | **`0.009–0.012 ms`** | `0` day draws | `<= 0.30/0.40 ms` | **PASS** |

- Open-ring `tools/bench/gpu-checks/render-atmosphere-hifi.ts` active-clock baseline also stays green with zero regressions (`apple · metal-3`): `laptop` (`1248x702`) worst `hifi-sky = 0.240 / 0.244 ms`, `apply = 0.107 / 0.109 ms`; `hero` (`2560x1440`) `hifi-sky = 0.396 / 0.400 ms` (`noon`), `0.468 / 0.473 ms` (`dusk`), `apply = 0.204 / 0.217 ms`.

### 2. Full-Frame `tools/bench` Reference Runs (`#5945` camera poses, `HEAD`, `err=0`)

- `banded-laptop-endcap` (`1440x810`): `gpu.terrain = 1.065 ms` (p95 `1.121`), coalesced `atmo-hifi-apply + waterfalls + clouds + cylinder-cityglow = 0.670 ms` (p95 `0.733`).
- `banded-hero-axis` (`2560x1440`): `gpu.terrain = 2.488 ms` (`#5945` baseline `3.38 ms`, coalesced with `hifi-sky`).
- `deep-hero-farland` (`2560x1440`): coalesced `atmo-hifi-apply + waterfalls + clouds + micro-life + ecology + cylinder-cityglow` improved from `1.931 ms` p50 (pre-`HIFI_APPLY_WITHIN_FROXEL`) to **`1.062 ms` p50** (`-45%`), with `gpu.terrain = 1.083 ms` (`#5945` baseline `1.44 ms`).

## Visual & Suite Verification

- **Visual reference comparison (`env -u CI pnpm --filter @arcward/tool-bench test:browser`):** `17/17` tests passed on `apple · metal-3` (`0.03%–1.21%` pixel deltas across all 7 baselined reference views, `0` regressions).
- **`atmosphere-hifi` guards & lifecycle unit suite (`vitest`):** `2/2` files (`24/24` tests) passing, plus `tsc --noEmit` passing cleanly.
- **Full-workspace strict Stage 2 verification (`pnpm check --strict`):** Running on the committed `HEAD` after formatting (`biome check --write`), with exact-head receipt (`pnpm check passed on <short sha> in <N> s ...`) posted on `PR #6267`.
