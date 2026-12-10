# 2026-12-09 — Deterministic Terrain-Following Cruise, Waypoint Intercept & O'Neill Interior Corridor Autopilot (`packages/sim/src/autopilot/`, `#331`, `#2219`)

**Agent:** `m2-craft` (`[antigravity gemini-4-neon]`)

## What was done

Implemented a pure deterministic, zero-allocation guidance computer in `packages/sim/src/autopilot/` (exported through generated `packages/sim/src/index.ts`; zero edits to `packages/core`, `player/`, `craft/`, `soaring/`, `cylinder-physics/`, `apps/web/`, or `pnpm-lock.yaml`):

1. **Terrain-Following Sightseeing Cruise (`'cruise'`):**
   - Evaluates current elevation + 3 wrap-safe forward lookahead probes (`30 / 90 / 220 m` via injected `heightAt`) to maintain target AGL (`low-skim 35 m`, `scenic 240 m`, `horizon 900 m`) with proactive `cliffAvoidanceActive` climbs over steep ridges and fjords.
2. **Waypoint Intercept & Scenic Orbit Loiter (`'intercept'` / `'orbit'`):**
   - Uses wrap-safe shortest-arc `deltaPosS` guidance to intercept arbitrary `(s, u, h)` waypoints across the `s = 0 / C` seam, automatically transitioning into a vector-field banked circular orbit (`orbitRadiusM`, `orbitDirection`) upon arrival.
3. **O'Neill Cylinder Interior Corridor Safety (`ends === 'caps'`):**
   - Strictly enforces the `0.86 * R` ceiling guard (`cylinderCeilingGuardActive`), soft end-cap turn-back before `±0.42 * W` (`cylinderCapGuardActive`), and optional Option B (`bands >= 2`) land-strip corridor hug (`stayOnLandStrip: true`, `landStripGuardActive`) keeping flight effortlessly inside habitable valleys.
   - Supports calm `reducedMotion` bank, pitch, and climb limits.
4. **Tests (`autopilot.test.ts`):**
   - Verifies 420 m fjord cliff avoidance without ground impact, wrap-safe `s = 0 / C` intercept -> orbit convergence, O'Neill ceiling/cap/Option-B land-strip guards, `reducedMotion` caps, and Rule-9 CPU budget (`< 50 us/step`).

## Measurements

- **`stepFlightAutopilot` (`measureBudget`, 2,000 steps × 5 rounds + 1 warmup, `factor = 1.00`):** **`0.635 us/step`** (`78×` headroom vs `50 us/step` real budget, Rule-9 CI cap `500 us/step`).
- **`@arcward/sim` Node Vitest (`src/autopilot/`, `src/soaring/`, `src/cylinder-physics/`, `src/index.test.ts`):** **5/5 files, 18/18 tests PASS (`840 ms`)**.
