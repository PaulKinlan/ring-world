# 2026-12-09 — Sim Flight Autopilot Engine v2 (`packages/sim/src/autopilot/`): Terrain-Contour AGL Following & Wrap-Safe Multi-Waypoint Circuit Mode

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issues:** `Refs #331`, `Refs #2219`
- **Branch:** `antigravity/feat-sim-autopilot-v2`

## What was built

Upgraded `@arcward/sim`'s zero-allocation flight autopilot engine strictly inside `packages/sim/src/autopilot/**` (100% backwards-compatible with existing `apps/web/src/flight-autopilot/` callers; zero edits to `packages/core`, `apps/`, or `pnpm-lock.yaml`):

1. **Terrain-Contour AGL Following (`contourFollow`, `contourTargetAltM`, `contourFollowActive`):**
   - Adds smooth rate-limited contour tracking over dramatic biomes (`karst-towers-v1`, `alpine-fjord-v1`, `mesa-buttes-v1`, `cloud-forest-v1`): climbs immediately over rising ridges/mesas while smoothly descending into valleys without bobbing.
   - Adds strict ocean-surface floor guard (`Math.max(0, groundH) + targetAglM`) so deep bathymetry trenches never pull low-altitude cruise below sea level + target AGL.
   - Tightens closed O'Neill cylinder ceiling (`CYLINDER_MAX_ALTITUDE_FRAC = 0.85`, clamping both `targetAltitudeM` and `contourTargetAltM` strictly `<= 0.85 * R`).
2. **Wrap-Safe Multi-Waypoint Circuit Mode (`mode: 'circuit'`, `waypoints`, `loop`):**
   - Follows sequential `FlightAutopilotWaypoint[]` legs using exact wrap-safe `deltaPosS` shortest-arc bearing across the `s = 0 / C` seam, smooth arrival-radius advancement, optional lap looping (`loop: true` increments `completedLaps`; `loop: false` transitions cleanly into final-waypoint orbit with `circuitCompleted = true`), and O'Neill Option B glass window-strip deflection (normalizing both even `bands: 6` & odd `bands: 3` -> `3L+3W` via exported `resolveAutopilotBandPairs`).
   - Zero per-step heap allocations (all new state fields live directly on reused `FlightAutopilotState`).

## Verification

- `node tools/check/src/cli.ts`: **PASS (16/16 incl. `layers`, `exports`, `determinism`, `test-hygiene`)**
- `./node_modules/.bin/biome check packages/sim/src/autopilot/`: **PASS (3 files, 0 issues)**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/autopilot/autopilot.test.ts`: **PASS (1/1 file, 6/6 tests, `0.661 us/step` vs `< 5 us/step` target / `50 us/step` real budget)**
- `./node_modules/.bin/vitest run --root apps/web --project node src/flight-autopilot/flight-autopilot.test.ts`: **PASS (1/1 file, 10/10 tests, 100% backwards-compatible)**
