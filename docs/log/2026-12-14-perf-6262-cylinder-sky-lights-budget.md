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
   - `AtmosphereHifiApplyPass` opened standalone/host passes without `depthReadOnly: true`, losing `HIFI_APPLY_HW_DEPTH` Early-Z rejection on sky (`depth == 0`) pixels and forcing depthless pipelines on downstream coalesced passes (`clouds`, `cylinder-cityglow`) whenever `habitat-lights` (`order 292`) skipped.
   - On closed cylinders (`airThicknessM = min(30 km, R)` -> `airOverR = 1.0`), upward/farland rays exceed `nearParams.x` (`minExit`) and exit the near-field fast path (`apply.wgsl:142`) into the full solver (`hifiNearCoveredDist`, unspecialized `lightSampleAtVec4x4` compiling all 4 light schemes including loops, and `skyFarAtmosphere`).
3. **`gpu.hifi-sky` (`0.62-1.21 ms` laptop / `2.11-3.33 ms` hero, `banded-hero-endcap = 3.33 ms` vs `0.50/0.60 ms` budget):**
   - On unbanded closed cylinders (`deep-cylinder`), `evalOneillWindowBand` was still compiled behind a runtime `bandPairs >= 0.5` check, inflating VGPR usage; on `banded-cylinder`, land and window strips shared mirror-raytrace live ranges.
   - Per-pixel `cylSkySurfaceLight` / `windowMirrorStateWgsl` / `cylLampLevel` recomputed frame-constant mirror kinematics (`open`, `tilt`, `sinTilt`, `cosTilt`, `lampLevel`, `skyLight`, `warmth`) and ran multi-strip loops (`HSKY_CYL_SOURCES = 1`) instead of CPU-prepacked frame constants + O(1) nearest-patch symmetry (`cylWindowCoverageNearest`).
   - `hskyFsGeneral` always ran the barrel quadratic intersection (`disc` `sqrt` + `tRing`) before testing whether a ray hit the interior closed end-cap (`wallNum >= 2 * capAA`), `shadeOneillEndCap` (`SKY_ENDCAP_WGSL`) evaluated 8 scalar hashes and trig calls despite already having `wqx, wqz, capRq`, and `hskyEvalStar` ran angular glare math even over opaque interior cylinder walls/endcaps when `HSKY_CYL_SOURCES != 0`.

## Changes Implemented (Stage 1 — Off-GPU)

1. **`habitat-lights` closed-cylinder daylight skip (`packages/render/src/habitat-lights/pass.ts`, `pass.test.ts`):**
   - When `ring.ends === 'caps'` (without `debugOverride`), compute `sunVis = Math.max(rawSunVis, skyLight * 0.92)` so closed cylinders fast-skip with `0` draws during interior daylight even over window strips or strip seams where local beam `sunVisible` is `0`. Open rings (`ends === 'rim'`) preserve raw `sunVisible`.
2. **`cylinder-cityglow` shader tightening (`packages/render/src/cylinder-cityglow/cylinder-cityglow.wgsl`):**
   - Pre-gated `mayHull`, `mayAxis`, and `mayCap` before beacon setup/HDR clamping, skipped `sin` + two `exp2` calls when `d2 >= 0.08` while preserving `min(d2LogF * 4800.0, 40.0)`, and tightened end-cap beacon radial cutoff (`rho2 < 0.09` -> `rho2 < 0.024`).
3. **`sky` shared precomputed helpers (`packages/render/src/sky/{cylinder-sources.ts,oneill.ts}`, `cylinder-sources.test.ts`):**
   - Added `CYLINDER_PRECOMPUTED_FLOATS = 8` and `packCylinderSourcePrecomputed(...)` (zero-allocation frame-constant packing of `[tiltRad, open, sinTilt, cosTilt, lampLevel, skyLight, warmth, mirrorHalfW]`), plus O(1) `cylSkySurfaceLightPre(...)` in `CYLINDER_SOURCES_SKY_WGSL`.
   - Vectorized `oneillNoise2` to SIMD `vec4<u32>` hashes, factored `shadeOneillEndCapTrig` using Chebyshev `sin3`/`sin9` + `exp2` (keeping `shadeOneillEndCap` intact), and added split `evalOneillLandBand` (zero mirror trig/raytrace) + `evalOneillWindowStrip` (closed-mirror early skip and precomputed half-width).
4. **`HifiSkyPass` & `hifi-sky.wgsl` specialization and geometry fast paths (`packages/render/src/atmosphere-hifi/{hifi-sky-pass.ts,hifi-sky.wgsl,guards.test.ts}`):**
   - Appended `cylPre0`/`cylPre1` (`336 B` uniform upload only when `cylMode !== 0`; `cylMode === 0` remains `256 B`).
   - Added `HSKY_HAS_BANDS` and `HSKY_FULL_CYL_AIR` pipeline specializations (omitted when false so existing `debugRing()` init constants remain unchanged).
   - Added early interior closed end-cap acceptance (`wallNum >= 2.0 * capAA`) before barrel quadratic `sqrt(disc)`, direct `(cp, sp)` vector normalization in `hskyShadeEndCap` (skipping `hifiFastAtan2` completely on lamp-only/dark cylinders), `exp2`-based `hskyFarAtmos`, split land vs window strip paths, O(1) `cylSkySurfaceLightPre` + `sky.cylPre1.x` lamp level, and skipping external star glare on opaque closed-cylinder bulkheads.
5. **`AtmosphereHifiPass` & `AtmosphereHifiApplyPass` specialization + standalone Early-Z (`packages/render/src/atmosphere-hifi/{tiers.ts,pass.ts,apply-pass.ts,apply.wgsl,lifecycle.test.ts,guards.test.ts}`):**
   - Exposed `lightKind` on `HifiAtmosphereResources`; added `HIFI_APPLY_CYL_SOURCES` and `HIFI_APPLY_FULL_CYL_AIR` specializations plus `exp2`-based `hifiApplyFastFarAtmos`.
   - When standalone (`!sharedColorPass`) with `ctx.depthView` present, `AtmosphereHifiApplyPass` now opens `#passDescRoDepth` (`depthReadOnly: true`, `HIFI_APPLY_HW_DEPTH = 1`), preserving hardware Early-Z sky rejection and downstream `ro-depth` coalescing (`clouds`, `cylinder-cityglow`) even when `habitat-lights` skips; writable-depth `sharedColorPass` continues to open depthless standalone.

## Verification Status

- **Stage 1 (Off-GPU):**
  - `@arcward/render` node unit suite: `347/347` files (`2529/2529` tests) passing prior to final `origin/main` merge; running full `pnpm check --strict --browser=none` after merging `origin/main` and recording exact-head receipt on `PR #6267`.
- **Stage 2 (Pending `[chromium-slot]`):**
  - Run live Apple Metal 3 BAAB per `#5945` (`open`, `banded`, `deep`) and `pnpm check --strict`.
