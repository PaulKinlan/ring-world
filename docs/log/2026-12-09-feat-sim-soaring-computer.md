# 2026-12-09 — `#331` / `#2219` Glider Total-Energy Variometer & Cross-Country Flight Computer (`packages/sim/src/soaring/`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-soaring-computer`
- **Issue:** Refs `#331`, Refs `#2219` (`#3319` item 2)

## Summary
Added a pure, deterministic, zero-allocation Glider Total-Energy Variometer, Final-Glide Reach Computer, and Cross-Country Session Tracker in `packages/sim/src/soaring/` (exported via generated `packages/sim/src/index.ts`; zero edits to `core`, `worldgen`, `player`, `craft`, `thermals`, `cylinder-physics`, or lockfile):

1. **`packages/sim/src/soaring/computer.ts` & `public.ts`:**
   - **Total-Energy Variometer (`createVariometerState`, `resetVariometerState`, `stepVariometer`):**
     - Energy-compensated climb rate `v_TE = v_h + (v_air * dv_air/dt) / g_eff` (using `effectiveGravityAt(spec, altM, 0)` clamped `>= 0.5 m/s²`), rejecting stick-thermal zoom climbs while reporting true atmospheric lift/sink.
     - Acoustic cue (`cue`: `mode: 'lift' | 'zero' | 'sink'`, `pitchHz` `520..1280 Hz` rising / `360..200 Hz` sink hum, `cadenceHz` `1.4..5.2 Hz` pulsed lift beeps, continuous pitch with `cadenceHz = 0` under `reducedMotion`).
     - Thermal-core centering guidance (`centeringHint: 'turn-left' | 'turn-right' | 'centered' | 'search'`) comparing smoothed yaw rate and TE climb trend.
   - **Final-Glide & Reach Computer (`computeGlideReach`):**
     - Shortest wrap-safe horizontal distance via `deltaPosS`, headwind/tailwind groundspeed adjustment, arrival `altitudeMarginM` & `reachable` flag, `maxReachM`, and `etaSeconds`.
     - Automatically accounts for O'Neill Cylinder low-g unloading (`effectiveLD = min(120, nominalLD / gravityRatio)` — e.g. `20:1` at half-gravity `h = R/2` inside Island Three!).
   - **Cross-Country Session Tracker (`createCrossCountryState`, `stepCrossCountrySession`):**
     - Tracks wrap-safe uninterrupted unpowered glide distance (`currentFlightDistanceM`, `longestFlightDistanceM`, `totalDistanceM`, `totalGlideTimeS`, `maxAltitudeM`, `maxAglM`, `peakClimbMps`, `flightCount`) with teleport jump guard (`<= 2 km/tick`) and clean landing reset preserving session bests.
2. **`packages/sim/src/soaring/soaring.test.ts`:**
   - Verifies stick-thermal zoom rejection, lift/zero/sink acoustic cues & `reducedMotion` mode, left/right/centered/search thermal centering, wrap-safe final-glide & headwind/O'Neill `20:1` L/D boost, cross-country wrap-safe session tracking across `s = 0`, and Rule-9 CPU budget.

## Verification & Measurements
- `node tools/check/src/cli.ts`: **PASS** (`14/14` incl. `exports`, `layers`, `perf-now`).
- `biome check` (`4` files): **PASS** (`0` issues).
- `tsc -p packages/sim/tsconfig.json --noEmit`: **PASS** (`0` errors).
- `@arcward/sim` Node Vitest (`src/soaring`, `src/cylinder-physics`): **2/2 files, 9/9 tests PASS** (`519 ms`).
- `measureBudget` combined eval (`stepVariometer + computeGlideReach`): **`0.1712 us/eval`** normalised (`runnerFactor = 1.00`, **`29×` headroom** vs `5 us` real budget / `50 us` CI 10× cap).
