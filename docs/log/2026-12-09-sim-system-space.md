# 2026-12-09 — `sim-system-space` (`#1397`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** `#1397`
- **Branch:** `antigravity/feat-sim-system-space`
- **Milestone / Wave:** Wave M6-A (`?flags=system-space`, `docs/design/29-leaving-the-ring.md`, `01-physics-and-scale.md`)

## What I Did

1. Authored `docs/tasks/sim-system-space.md` defining the dormant-safe opt-in `?flags=system-space` boundary, zero-alloc `SystemSpaceSnapshot`, and performance budgets (`<= 0.005 ms` dormant / `<= 0.15 ms` active).
2. Implemented `packages/sim/src/system-space/`:
   - `types.ts`: `SYSTEM_SPACE_FLAG`, coordinate/port constants, `RimLaunchPort`, `SystemSpaceShadowPlates`, `SystemSpaceReturnGuidance`, `SystemSpaceOrbitalControls`, and `SystemSpaceSnapshot`.
   - `ports.ts`: deterministic rim-wall launch ports perched above rim-wall scale height (`rimWallHeightM + 2,000 m`) along alternating north/south edges, `WeakMap`-cached per `RingSpec`, with zero-alloc seam-wrapped proximity queries (`nearestRimPortInto`).
   - `orbit.ts`: pure 64-bit star-centered ring kinematics (`updateRingStarFrame`, `updateShadowPlatesInto`, `ringPosToStarPosVelInto`, `starPosToRingPosInto`, `smootherstep01`) derived strictly from `RingSpec` data with zero `ringClass` string branching (star-centered for `squares`, heliocentric orbital at `sqrt(L) AU` with axial tilt for `orbital`/`artificial`).
   - `state.ts`: `WeakMap<World, SystemSpaceRuntime>`, preallocated snapshot + `16`-point `trajectoryPreview` buffer, `beginRimLaunch`, `beginReturnEntry`, `setOrbitalControls`, `requestInterRingJump`, and `abortSystemSpaceToSurface`.
   - `system.ts`: auto-discovered system at `order: 240` driving launching, Float64 inertial/assisted orbital cruise, quintic spin-matched return entry back to port dock coordinates, live trajectory arcs, and discrete lifecycle telemetry via `obs.event`.
   - `system-space.test.ts`: 5 tests verifying unique `order: 240`, zero-cost dormancy, deterministic rim ports & `s = 0` seam wrap, spin-speed departure (`~7 km/s` small, `~1,225 km/s` great), Float64 straight-line inertial coast, whole-ring controls, Builders' Gate jump requests, quintic return docking, and `measureBudget` CPU limits.
3. Exported public `system-space` symbols alphabetically in `packages/sim/src/index.ts` strictly between `./survey/` and `./thermals/`.

## Verification

- `pnpm biome check --write docs/tasks/sim-system-space.md packages/sim/src/index.ts packages/sim/src/system-space`: PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/sim typecheck`: PASS.
- `pnpm --filter @arcward/sim exec vitest run --project node`: `31 passed | 1 skipped (32)`, `271 passed | 1 skipped (272)` (`src/water/capture.test.ts` pre-existing skip; `system-space.test.ts` `5/5` PASS).
  - Dormant tick budget (`measureBudget`): `0.0035 us/tick` (`factor=6.00`, budget `5 us`).
  - Active orbital tick budget (`measureBudget`): `0.181 us/tick` (`factor=6.00`, budget `150 us`).
- `node tools/check/src/cli.ts`: PASS.
- `pnpm turbo typecheck lint --affected` + `pnpm --filter @arcward/web build`: PASS.
