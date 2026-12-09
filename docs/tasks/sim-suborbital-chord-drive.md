---
id: sim-suborbital-chord-drive
title: "Tier 4 sub-orbital pulse and ballistic chord drive for personal craft"
milestone: M2
wave: 16
package: packages/sim
owns:
  - packages/sim/src/craft/chord/**
  - packages/ui/src/panels/chord-arc/**
  - apps/web/src/chord-drive/**
  - apps/web/src/flags/chord-drive*
depends_on: [sim-flycycle-and-boost, sim-craft-bridge]
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 13-fast-travel.md
  - 21-player-movement-and-camera.md
  - 30-accessibility.md
---

## Goal

Add the Tier 4 Sub-Orbital Pulse / Chord Drive (plan `2026-12-09-future-milestones.md` Wave M2-16, `Refs #331`) behind `?flags=chord-drive` so players flying a personal ship above the atmosphere slab (`h >= craftAirThicknessM(ring)`, `30 km` at `1 g`) can execute physically derived ballistic chord hops across regional and inter-province distances (`50 km` to `10,000+ km`) using the ring's exact rotating-frame kinematics (`rotatingFrameAccel`), with a deterministic arc preview, gentle automatic entry-braking assist before atmosphere re-entry, and zero impact on default gameplay or `packages/core` when the flag is off.

## Consumes

- From `@arcward/core` (existing, zero changes): `RingPos`, `RingSpec`, `TILE_BASE_M`, `TILE_QUADS`, `FRAME_BUDGET_MS`, `floorMod`, `normalisePos`, `fromAbsS`, `deltaPosS`.
- From `@arcward/sim` (`packages/sim/src/craft/**`, existing): `CraftState`, `CraftControls`, `ringOmegaRadS`, `ringGravityMps2`, `craftAirThicknessM`, `airDensityAt`, `rotatingFrameAccel`, `MIN_AXIS_CLEARANCE_M` (uses standard float64 `Math.*` matching `packages/sim/src/craft/physics.ts`; Layer 5 `@arcward/sim` does not depend on `@arcward/detmath`).
- From `@arcward/obs` (existing): `obs.event` (low-frequency lifecycle events only; never per-tick or raw coordinates).
- From `@arcward/perfkit` (existing devDep): `measureBudget`.

## Produces

### PR 1/2 — Pure deterministic chord-drive solver (`packages/sim/src/craft/chord/**`, plus additive re-exports in `packages/sim/src/index.ts`)

- `CHORD_DRIVE_FLAG = 'chord-drive'`
- `ChordHopPlan`:
  - `valid: boolean` (`false` if target is invalid, below `MIN_AXIS_CLEARANCE_M`, or on an invalid ring)
  - `launchPos: RingPos`, `targetPos: RingPos`
  - `deltaS_m: number` (shortest signed circumferential arc via `deltaPosS`, metres), `deltaU_m: number` (metres)
  - `apexAltM: number` (radial-inward peak above datum, capped strictly below `ring.radiusM - MIN_AXIS_CLEARANCE_M`)
  - `flightTimeS: number` (real-time flight duration, seconds)
  - `launchVelS: number`, `launchVelU: number`, `launchVelH: number` (initial ring-relative velocity in m/s)
  - `peakMachApprox: number`, `minEffectiveG: number` (approaches `0 g` on anti-spinward chords where `velS ≈ -omega * r_eff`, per design `01` & `13`)
  - `samples: readonly ChordArcSample[]` (fixed 32-point deterministic trajectory preview for HUD/reticle projection, zero per-tick allocations via scratch buffer)
- `planChordHop(ring: RingSpec, start: RingPos, target: RingPos, opts?: ChordPlanOptions): ChordHopPlan`:
  - Pure, deterministic, float64 rotating-frame ballistic solver matching `packages/sim/src/craft/physics.ts` (zero `Math.random` or wall-clock calls).
  - Physics check (`01-physics-and-scale.md`):
    - Spin speed `v = sqrt(g * r)`: `3.13 km/s` (bishop `r = 1,000 km`), `7.0 km/s` (small `r = 5,000 km`), `31.3 km/s` (tuned `r = 100,000 km`), `135 km/s` (orbital `r = 1.86e6 km`), `1,225 km/s` (great `r = 1.53e8 km`) at `1 g = 9.80665 m/s^2`.
    - Atmosphere scale height `H = 8.5 km * (g_0 / g)`; zero aerodynamic drag at/above `craftAirThicknessM(ring)` (`30 km` at `1 g`, `60 km` at `0.5 g`, clamped to `0.95 * rimWallHeightM`).
    - Anti-spinward chord velocity `v_s = -omega * r_eff` yields exact `effectiveG = 0` (inertial straight-line chord across the ring interior).
    - Clamps maximum chord speed per ring class so a regional hop (`50–2,000 km`) completes in `15–90 s` while preserving visible curvature and smooth streaming handover.
- `stepChordDrive(ring: RingSpec, state: ChordDriveState, controls: CraftControls, dtS: number, out?: ChordDriveState): ChordDriveState`:
  - Advances ballistic pulse climb -> vacuum coast (using exact `rotatingFrameAccel` RK2 midpoint integration in float64) -> automatic atmosphere re-entry flare & handoff back to `ship` hover at `altAglM >= 150 m` (never impacts terrain; emergency abort returns cleanly to manual ship control at any tick).
  - Strictly finite-guarded (`NaN`/`Infinity` inputs cannot corrupt `RingPos` or velocity); sets `discontinuity: false` throughout smooth flight so floating-origin rebases remain seam-free.

### PR 2/2 — Dormant HUD chord-arc preview pill & lazy web bridge (`packages/ui/src/panels/chord-arc/**`, `apps/web/src/chord-drive/**`, `apps/web/src/flags/chord-drive*`)

- Dormant UI panel `mountChordArcPanel(host)` in `packages/ui/src/panels/chord-arc/` (strictly zero `@arcward/sim` imports inside `packages/ui`; receives plain data snapshots via `CustomEvent` + `CHORD_DRIVE_READY_EVENT` handshake):
  - Displays launch readiness (`Climb above air slab: XX km`), target bearing/distance, apex altitude, ETA, and `0.00 g` weightless-chord indicator with WCAG 2.2 AA contrast (`>= 4.5:1`), `prefers-reduced-motion`, `forced-colors`, and `.aw-clean` auto-hide.
  - `hidden = true` and `0` DOM work when `?flags=chord-drive` is inactive.
- Lazy web flag `apps/web/src/flags/chord-drive.ts` + `apps/web/src/chord-drive/boot.ts`:
  - Dynamic `import('../chord-drive/boot.ts')` only when `?flags=chord-drive` is active; guarded `KeyG` (set/clear chord target from survey aim) and `KeyH` (engage/abort pulse climb) respecting `defaultPrevented`, modifiers, `repeat`, editable targets, `dialog[open]`, and `.aw-clean`.

## Steps

1. **PR 1/2 (`packages/sim`):** Write unit tests first (`packages/sim/src/craft/chord/chord.test.ts`) covering:
   - Exact zero-gravity anti-spinward chord (`effectiveG === 0` at `velS = -omega * r_eff`) on all 5 ring classes (`bishop`, `small`, `tuned`, `orbital`, `great`).
   - Great-ring `s = 0` seam wrap (`9.6e11 m`) round-trip landing accuracy within `< 50 m` of target.
   - Determinism (bit-identical output across repeated runs, zero `Math.random` or wall-clock calls).
   - Non-finite/out-of-bounds input guards, `MIN_AXIS_CLEARANCE_M` apex clamp, and clean mid-flight abort.
   - CPU budget test using `measureBudget` (`@arcward/perfkit`): `planChordHop` `< 0.05 ms` real (`0.5 ms` CI 10x cap), `stepChordDrive` `< 0.01 ms` real (`0.1 ms` CI 10x cap).
2. Implement `packages/sim/src/craft/chord/{types,solver,step}.ts` and additive exports in `packages/sim/src/index.ts`.
3. **PR 2/2 (`packages/ui` + `apps/web`):** Build dormant `packages/ui/src/panels/chord-arc/` + unit & Chromium browser tests (`measureBudget` update `< 0.15 ms` real, dormant `< 0.01 ms`), then lazy `apps/web/src/chord-drive/boot.ts` + `apps/web/src/flags/chord-drive{.ts,.test.ts,.browser.test.ts}`.
4. Verify on real Chrome Apple Metal 3 with `?flags=craft,chord-drive` (and bare `/` confirming dormant/zero impact) with `0` console/WebGPU errors.

## Definition of done

- Both PRs pass `node tools/check/src/cli.ts`, package `typecheck`, `lint`, and Node + Chromium tests.
- Every physical number matches `docs/design/01-physics-and-scale.md` (`v = sqrt(g * r)`, `H = 8.5 km * (g_0 / g)`, exact `rotatingFrameAccel`).
- `planChordHop` `< 0.05 ms` and `stepChordDrive` `< 0.01 ms` measured via `measureBudget`; HUD update `< 0.15 ms`, dormant cost `~0.0001 ms`.
- Zero `packages/core` edits, zero `pnpm-lock.yaml` edits, zero manual Cloudflare secrets.
- Switched on in the deployed preview page behind `?flags=chord-drive` and verified visually (default page unchanged when flag is off).

## Out of scope

- Off-ring system-space departure and inter-ring jump gates (Milestone M6, `docs/design/29-leaving-the-ring.md`).
- Compressed under-floor tube rides and rim-wall station networks (Milestone M4, `worldgen-transit` / `sim-transit`).
- Custom GLB ship meshes (handled by `#186` `assets-model-personal-ship` + `models-integration`).
