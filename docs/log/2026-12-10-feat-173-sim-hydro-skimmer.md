# 2026-12-10 — River Hydro-Skimmers & Continental River-Current Physics in `@arcward/sim` (`Refs #173` Mechanic #5)

- **Tool / Model:** Antigravity (`gemini-4-neon-high`), worker `render-trees`
- **Branch:** `antigravity/feat-173-sim-hydro-skimmer` (from `origin/main` `62eea5fd4`)
- **Scope (`6` files, strictly inside `packages/sim/` + log):**
  - `packages/sim/src/hydro-skimmer/types.ts`
  - `packages/sim/src/hydro-skimmer/model.ts`
  - `packages/sim/src/hydro-skimmer/public.ts`
  - `packages/sim/src/hydro-skimmer/hydro-skimmer.test.ts`
  - `packages/sim/src/index.ts` (regenerated via `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/sim`)
  - `docs/log/2026-12-10-feat-173-sim-hydro-skimmer.md`
  - Zero edits to `packages/core/`, `packages/render/`, `packages/ui/`, `apps/web/`, `README.md`, or `pnpm-lock.yaml`.

## What changed

### 1. Deterministic IEEE-754 Math Primitives (`packages/sim/src/hydro-skimmer/model.ts`)
- Pure float64 `exactSkimmerSqrt`, `exactSkimmerHypot2`, `exactSkimmerHypot3` via portable endian-safe `Int32Array` high-word exponent halving + 6 Newton-Raphson iterations (`< 1e-14` relative error across `[1e-290, 1e290]`, overflow-safe at `1e200`, zero `BigInt` hot-loop allocations, zero banned math/clock/timer calls).
- Overflow-safe & `s = 0` seam-safe `offsetHydroSkimmerPosInPlace` handling `ts0 = 1e308` cleanly with `-0 -> +0` normalization.

### 2. Hydrofoil Lift, River-Current Assist, Coriolis Bank Pressure & Rim-Cascade Glider Handoff
- **3-Regime Hydrofoil Physics (`evaluateHydroSkimmerInto` / `evaluateHydroSkimmer`):**
  - Smooth C1 transition across `'displacement' -> 'planing' -> 'foil-borne'` driven by exact centrifugal-gravity-modulated foil takeoff speed `v_takeoff = sqrt((2 * m * g_eff) / (rho_w * A_foil * Cl_max))` (`~8.64 m/s` at `1 g`, `0.08 m^2` foil).
  - Anti-spinward travel lowers `g_eff` and strictly reduces `foilTakeoffSpeedMps` compared to spinward travel (`bishop > small > orbital > great`).
  - Lifting the hull clear onto submerged foils (`CD_DISPLACEMENT_HULL = 0.055`, `CD_PLANING_HULL = 0.032`, `CD_FOIL_SUBMERGED = 0.022`) slashes total hydrodynamic drag (`foilDragDropRatio < 0.1`) and collapses wake power & spray intensity.
  - Models incipient foil cavitation speed limit from local static + hydrostatic pressure margin (`cavitationSpeedMps`, `cavitating`, quadratic drag surge above onset).
- **Downhill River-Current Assist, Bank Banking & Rim-Cascade Glider Handoff:**
  - Models downhill river slope gravity assist (`m * g_eff * slopeGrade`), water-relative hydrodynamic drag & waterjet propulsion work (`F * |v_rel| * dt`), ring Coriolis lateral acceleration (`2 * omega * v_ground`) and foil bank pressure (`coriolisBankPressurePa`), river-bend centripetal banking & minimum safe turn radius (`withinTurnLimit`), and the rim-cascade mist-thermal hydro-to-glider launch window (`gliderHandoffReady`, `gliderClimbRateMps`, suppressed under cavitation).
- **Fixed-Step Midpoint Integrator (`createHydroSkimmerState` / `stepHydroSkimmer`) & Full Run Solver (`solveRiverSkimRun` / `compareHydroSkimmerDirections`):**
  - Verified live `stepHydroSkimmer` parity with `solveRiverSkimRun`, downstream vs upstream speed/distance/energy-per-km advantage across all 5 ring presets (`bishop`, `small`, `orbital`, `tuned`, `great`), and `NaN`/degenerate `RingSpec` guards.

## Verification

### Off-GPU verification (pre-`[gpu-lock]`)
- `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/sim`: updated `packages/sim/src/index.ts`
- `pnpm exec biome check --write --vcs-enabled=false packages/sim/src/hydro-skimmer/ packages/sim/src/index.ts`: PASS (`5` files clean)
- `pnpm --filter @arcward/sim exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/sim exec vitest run --project node --repeats 10 src/hydro-skimmer/hydro-skimmer.test.ts`: PASS (`6/6` tests x10 in `122 ms`)
  - Rule-9 `measureBudget` (`eval+solveRiverSkimRun`): **`raw=0.0274–0.0404 ms/call`**, **`norm=0.0274–0.0404 ms/call`** (real budget `<= 0.05 ms/call`, 10x CI cap `0.50 ms/call`, `factor=1.00`)
- `pnpm --filter @arcward/sim exec vitest run --project node`: PASS (`80 passed | 1 skipped (81)` files / `620 passed | 1 skipped (621)` tests in `6.61 s`, pre-existing `water/capture.test.ts` skip)
- `pnpm check --browser=none --no-shared-browser`: PASS in `32 s` (`17/17` repo checks; `11/11` affected tasks across `@arcward/sim`, `@arcward/web`, `@arcward/collector` lint/typecheck/build/node)
- Hygiene scan: `0` banned math/clock/timer calls, `0` `/Users/` paths, `0` `#8544` IP hits.

### Full GPU `pnpm check` (under `[gpu-lock CLAIM]` on latest `origin/main` `0c66456e4`)
- Merged `origin/main` (`0c66456e4`) cleanly into `antigravity/feat-173-sim-hydro-skimmer` (`e4baa0fae`), `pnpm install --frozen-lockfile --prefer-offline` up to date.
- `pnpm check` passed on `e4baa0fae` in `16 s`:
  - Repo checks: `17/17` passed
  - Typecheck, lint, Node tests, and build (affected): `11/11` tasks passed in `7.7 s` (`@arcward/sim` `80/81` files `620/621` tests, `@arcward/web` `264/264` files `1505/1505` tests + `vite build` `2291` modules, `@arcward/collector` `34/34` files `278/278` tests)
  - Browser tests (`@arcward/sim`): `1 passed (1)` file / `3 passed (3)` tests (`src/core/worker.browser.test.ts`) in `3.29 s` (`4.2 s` total)
