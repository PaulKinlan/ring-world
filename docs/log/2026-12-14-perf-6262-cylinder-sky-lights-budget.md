# 2026-12-14 — Closed-cylinder `hifi-sky`, `atmo-hifi-apply`, and `habitat-lights`/`cylinder-cityglow` optimization (`#6262`)

- **Issue:** `#6262` (`Closes #6262`)
- **Contributor:** `[antigravity render-sky]`
- **Branch:** `antigravity/perf-6262-cylinder-sky-lights-budget`
- **Upstream log:** `docs/log/2026-12-14-perf-5945-cylinder-gpu-measure.md` (`#5945`)
- **Design & budgets:** `docs/design/36-oneill-cylinders.md`, `docs/design/34-rendering-pipeline.md`, `packages/core/src/budgets.ts` (`CYLINDER_GPU_BUDGETS_MS`, `cylinderFrameGpuBudgetsMs`)

## Scope & Owned Files

- `packages/render/src/atmosphere-hifi/**` (`hifi-sky-pass.ts`, `hifi-sky.wgsl`, `apply-pass.ts`, `apply.wgsl`, unit tests)
- `packages/render/src/sky/**` (`oneill.ts`, `cylinder-sources.ts`, unit tests)
- `packages/render/src/habitat-lights/**` (`pass.ts`, `placement.ts`, unit tests)
- `packages/render/src/cylinder-cityglow/**` (`model.ts`, `cylinder-cityglow.wgsl`, `pass.ts`, unit tests)
- `docs/log/2026-12-14-perf-6262-cylinder-sky-lights-budget.md`

## Initial Diagnosis (from `#5945` baselines + shader/CPU analysis)

1. **`habitat-lights` (`order 292`) and `cylinder-cityglow` (`order 355`) activating at `?t=0.5`:**
   - **Cross-package clock mismatch (filed separately):** On `/r/glasshouse?cylinder=banded-cylinder|deep-cylinder&t=0.5&flags=oneill-cylinder,cylinder-light-sources`, `glasshouse` uses an `orbital` light scheme (`phase = 0.244 rad`). `timeForT` (`apps/web/src/world.ts`) solves `t=0.5` via `timeForDayFraction` (orbital scheme noon) rather than the active `cylinder-light-sources` clock (`frameDayFractionAt`), putting `cylinderSourceDayFraction` at `0.9167` (`banded@1707`) and `0.0` (`deep@0`) — midnight for the cylinder sources (`sunVisible = 0`, `skyLight = 0.02`).
   - **In-package daylight & skip gaps (`habitat-lights`):** Unlike `cylinder-cityglow` (which gates on `Math.max(sunVis, skyLight * 0.92)`), `habitat-lights` only checked local beam `sunVisible` and ignored interior `skyLight` on closed cylinders (`ends === 'caps'`), failing to fast-skip when a closed-cylinder camera stands over a window strip or strip seam during bright interior daylight.
   - **In-package coalescing & shader cost (`cylinder-cityglow`):** Optimizing `cylinder-cityglow.wgsl` night-pass math (tighter spatial cutoffs on axis/endcap beacon exponential lobes and float16/scalar reductions) and enabling read-only depth Early-Z on its `atmo-hifi-apply` coalescing host reduces GPU cost both on nocturnal/shadowed closed cylinders and when co-running in `sharedColorPass`.
2. **`gpu.atmo-hifi-apply` on `deep-hero-farland` (`1.38 ms` p50 / `2.36 ms` p95 vs `0.50 ms` `atmosphere` budget):**
   - `AtmosphereHifiApplyPass` opened standalone/host `sharedColorPass` without `depthReadOnly: true`, losing `HIFI_APPLY_HW_DEPTH` Early-Z rejection on sky (`depth == 0`) pixels and forcing depthless pipelines on downstream coalesced passes (`clouds`, `cylinder-cityglow`).
   - On closed cylinders (`airThicknessM = min(30 km, R)` -> `airOverR = 1.0`), upward/farland rays exceed `nearParams.x` (`minExit`) and exit the near-field fast path (`apply.wgsl:142`) into the full solver (`hifiNearCoveredDist`, unspecialized `lightSampleAtVec4x4` compiling all 4 light schemes including loops, `skyFarAtmosphere`, and `hifiEvalNearAerial` with `SkyView` transcendentals even inside `froxelMaxDistM`).
3. **`gpu.hifi-sky` (`0.62-1.21 ms` laptop / `2.11-3.33 ms` hero, `banded-hero-endcap = 3.33 ms` vs `0.50/0.60 ms` budget):**
   - `HifiSkyPass` forced `HSKY_STAR_MODE = 2` unconditionally for banded cylinders (`windowBandPairCount(ring) > 0`), preventing dead-code elimination of dual star layers and galactic dust `hskyVnoise2` even on solid endcaps and bright views.
   - Per-pixel `cylSkySurfaceLight` / `windowMirrorStateWgsl` / `cylLampLevel` recomputes frame-constant mirror kinematics (`open`, `tilt`, `sinTilt`, `cosTilt`, `lampLevel`, `skyLight`, `warmth`) and runs multi-strip loops (`HSKY_CYL_SOURCES = 1`) instead of CPU-prepacked frame constants + O(1) nearest-patch symmetry (`cylWindowCoverageNearest`).
   - `shadeOneillEndCap` (`SKY_ENDCAP_WGSL`) evaluates 8 scalar hashes, `cos/sin(phi)` + `sin(3*phi)` + `sin(9*phi)` in `f32` despite already having `wqx, wqz, capRq`, and `hskyEvalStar` runs angular glare math even behind opaque interior cylinder walls/endcaps when `HSKY_CYL_SOURCES != 0`.
