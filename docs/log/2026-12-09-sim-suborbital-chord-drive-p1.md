# 2026-12-09 — `sim-suborbital-chord-drive` PR 1/2 (`packages/sim/src/craft/chord/**`)

- **Tool / model:** `[antigravity gemini-4-neon-xhigh]`
- **Task:** `docs/tasks/sim-suborbital-chord-drive.md` PR 1/2 (`Refs #331`, Milestone M2, behind `?flags=chord-drive`)
- **Branch:** `antigravity/feat-331-sim-chord-drive-p1`

## What changed

- Added pure deterministic float64 rotating-frame ballistic chord solver and RK2 phase stepper in `packages/sim/src/craft/chord/`:
  - `types.ts`: `CHORD_DRIVE_FLAG = 'chord-drive'`, `CHORD_ARC_SAMPLES = 32`, `CHORD_REENTRY_HANDOFF_AGL_M = 150`, `ChordHopPlan`, `ChordArcSample`, `ChordPlanOptions`, `ChordDriveState`, `ChordPhase`, and `ChordRejectReason`.
  - `solver.ts`: `planChordHop`, `solveBallisticChord`, `maxChordSpeedMps`, `createChordHopPlan`, `createChordArcSamples`, `sinMinusX`, `offsetPosSInPlace`, `isFiniteRingPos`, and `isValidChordRing`.
    - Exact inertial straight-line chord derivation matching `rotatingFrameAccel` in `packages/sim/src/craft/physics.ts`, written in cancellation-free half-angle (`2 sin^2(phi/2)`) and `sin(phi) - phi` forms so float64 precision holds even for `~1e-6 rad` angles on a `1.53e11 m` Great Ring.
    - Exact zero-gravity anti-spinward chords (`velS = -omega * r_eff` -> `minEffectiveG === 0`) verified across all 5 ring classes (`bishop`, `small`, `tuned`, `orbital`, `great`); automatically prefers weightless anti-spinward flight when the natural zero-g coast duration falls within `[15, 90] s`.
    - Regional `50–2,000 km` hops complete within `15–90 s` while scaling speed caps by ring class (`max(25 km/s, 1.05 * vSpin)`), strictly enforcing `MIN_AXIS_CLEARANCE_M` (`apexAltM < ring.radiusM - MIN_AXIS_CLEARANCE_M`), rim margins (`RIM_MARGIN_M`), and non-finite input guards.
    - Supports zero-allocation scratch buffers (`opts.out`, `opts.samplesOut`) for the fixed 32-point trajectory preview.
  - `step.ts`: `createChordDriveState`, `engageChordDrive`, `stepChordDrive`, `abortChordDrive`, and `applyChordDriveToCraft`.
    - Advances `pulse-climb` -> pure unforced float64 `rotatingFrameAccel` RK2 midpoint `ballistic-coast` (adaptive substeps up to 32 keeping `<= 0.05 s` and `<= 0.001 rad`) -> C1-continuous cubic Hermite atmosphere `reentry-flare` -> `handoff` at `altAglM >= 150 m` with `vel = 0`, `discontinuity: false` throughout, low-frequency `obs.event` lifecycle telemetry (zero per-tick calls, zero raw coordinates), and clean mid-flight abort at any tick.
  - `chord.test.ts`: 10 TDD unit tests covering all 5 ring classes' exact `0 g` anti-spinward chords, regional `15–90 s` timing, Great Ring `s = 0` seam (`9.6e11 m`) round-trip landing accuracy `< 50 m`, pure unforced RK2 accuracy `< 5 m` across both Great Ring `s = 0` seam and `1,500 km` curved Bishop Ring chords, determinism & zero-alloc scratch reuse, non-finite/rim/`MIN_AXIS_CLEARANCE_M`/abort guards, and `@arcward/perfkit` `measureBudget` CPU checks.
- Exported all new chord-drive symbols alphabetically from `packages/sim/src/index.ts` (strictly additive; zero `packages/core` or `pnpm-lock.yaml` edits).

## Measurements & Checks

- TDD red confirmed (`src/craft/chord/chord.test.ts` failed cleanly before implementation).
- `planChordHop` (`@arcward/perfkit` `measureBudget`, 200 iters/round, Great Ring): **`0.00422 ms/call`** normalised (`factor = 1.00`, real budget `< 0.05 ms`, `11.8x` headroom; CI 10x cap `0.5 ms`).
- `stepChordDrive` (`@arcward/perfkit` `measureBudget`, 1,000 iters/round, `ballistic-coast` RK2): **`0.00043 ms/call`** normalised (`factor = 1.00`, real budget `< 0.01 ms`, `23.3x` headroom; CI 10x cap `0.1 ms`).
- Pure unforced RK2 `ballistic-coast` accuracy: **`< 5 m`** on both `1,000 km` Great Ring `s = 0` seam (`9.6e11 m`) and `1,500 km` (`1.5 rad`) curved Bishop Ring hops; full lifecycle with automatic re-entry flare hands off cleanly within `< 1 m` at `altAglM >= 150 m` with `discontinuity: false`.

## Left for PR 2/2

- Dormant `packages/ui/src/panels/chord-arc/**` HUD preview pill and lazy `apps/web/src/flags/chord-drive*` + `apps/web/src/chord-drive/**` integration (`?flags=chord-drive` OFF by default).
