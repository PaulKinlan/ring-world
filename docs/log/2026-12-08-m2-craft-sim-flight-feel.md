# Session log: M2 craft sim flight feel, predictive terrain hover, VTOL hold & exospheric pulse drive (#331)

- **Date:** 2026-12-08 (UTC 2026-12-09T05:15Z)
- **Tool / model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-331-sim-craft-flight-feel`
- **Issue:** Refs `#331` (`docs/tasks/sim-flycycle-and-boost.md`)

## What was done

Upgraded `packages/sim/src/craft/` flight feel and sub-orbital progression strictly behind `?flags=craft` while preserving zero-allocation steady-state stepping and `10^-12` vacuum ballistic conservation:

1. **Smooth flycycle ground-effect feathering & predictive upslope anticipation (`tuning.ts`, `step.ts`):**
   - Replaced the discontinuous vertical cutoff at `altAboveTarget <= 4.0 m` with a C1 cubic Hermite cushion fade across `[2.5 m, 6.5 m]` (`FLYCYCLE_CUSHION_FULL_M` .. `FLYCYCLE_CUSHION_FADE_END_M`) so cresting hills and ridge hops never snap vertically.
   - Added a zero-allocation forward terrain look-ahead sample (`FLYCYCLE_LOOKAHEAD_S = 0.16 s`, capped `<= 14 m`, strictly upslope-only) with clamped slope-rate feedforward so fast flycycles (35–85 m/s) glide smoothly up rising terrain instead of slamming into `minClearanceM`, while leaving stationary hovering, downslopes, and flat water untouched.
2. **Personal ship atmospheric VTOL station-keeping & soft landing (`tuning.ts`, `step.ts`):**
   - Fixed the atmospheric drop-on-release bug where releasing throttle (`shipHasThrust === false`) cut aerodynamic lift to `0`. In atmosphere (`rho > 0 && !descend`), the ship now smoothly counterbalances apparent ring gravity (guarded by `Number.isFinite(scratchRot.aH)`) and damps hands-off vertical drift (`SHIP_ATMO_HOVER_DAMP_PER_S = 2.4`), releasing cleanly when `descend` is held for soft landings. In vacuum (`rho === 0`), zero stabilizers apply (100% pure rotating-frame ballistics).
3. **Ring-scaled Exospheric Pulse / Chord Drive (`tuning.ts`, `step.ts`):**
   - Below `SHIP_PULSE_AIR_THRESHOLD = 0.05`, holding Boost smoothly ramps thrust from atmospheric boost (`108 m/s²`) up to ring-scaled exospheric pulse acceleration (`clamp(vSpin * 0.10, 600, 6000) m/s²`) with reduced vacuum capacitor drain (`0.55x`), allowing seamless anti-spin orbital float (`effectiveG < 0.05`) and high-speed ring/chord arcs above the 30 km air slab while keeping sea-level cruise (`250 m/s`) and boost (`900 m/s`) unchanged.

## Verification & Measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/sim typecheck`: PASS
- `biome check packages/sim/src/craft/`: PASS
- `pnpm --filter @arcward/sim exec vitest run src/craft/ src/worker.test.ts`: **4/4 files, 35/35 tests PASS**
  - Vacuum ballistic 600-tick drift: `relL = 5.999e-13`, `relE = 1.219e-12` (`< 1e-4`)
  - `stepCraft` CPU (`measureBudget`, budget `< 100 us`): `flycycle = 1.01 us`, `ship = 0.68 us`
  - Full `stepWorld` with craft: `flycycle = 32.75 us/tick`, `ship = 17.36 us/tick` (budget `< 2000 us`)
