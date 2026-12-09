# 2026-12-09 — Starship Landing-Pad Lock-On, Approach-Funnel Guidance & Auto-Flare Docking Computer

- **Agent:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/feat-sim-starship-docking-and-landing-computer`
- **Scope:** Deterministic No Man's Sky-inspired starship landing-pad discovery, approach-funnel glideslope guidance, automatic wave-off, crosswind-compensated auto-flare touchdown & instant boost-launch computer in `packages/sim/src/starship-nav/` (`0` edits to `packages/sim/src/index.ts`, `packages/core`, lockfile, or workflows).

## What was built

1. **Types & Zero-Alloc Scratch Constructors (`packages/sim/src/starship-nav/types.ts`):**
   - Lifecycle phases: `'out-of-range' | 'acquiring' | 'funnel-aligned' | 'final-flare' | 'docked' | 'launch-boost'`.
   - Wave-off reasons: `'none' | 'overspeed' | 'overbank' | 'pad-obstructed' | 'underground' | 'aborted'`.
   - Constants aligned 1-to-1 with `StarshipDocksPass` (`STARSHIP_PAD_CELL_M = 760`, `STARSHIP_PAD_APPROACH_RANGE_M = 650`, `STARSHIP_PAD_MIN_GROUND_H_M = 1.2`, `STARSHIP_PAD_MIN_PERIMETER_H_M = -0.5`, `STARSHIP_PAD_MAX_RELIEF_RATIO = 0.55`, `STARSHIP_GLIDESLOPE_TAN = 0.4452`, `STARSHIP_LAUNCH_BOOST_DURATION_S = 1.6`, `STARSHIP_LAUNCH_REACQUIRE_COOLDOWN_S = 4.0`).
   - Reusable zero-alloc constructors (`createEmptyStarshipLandingPad`, `copyStarshipLandingPadInto`, `createEmptyStarshipDockingStepResult`).

2. **Deterministic Pad Discovery & Lock-On (`packages/sim/src/starship-nav/pads.ts`):**
   - Mirrors `StarshipDocksPass` (`packages/render/src/starship-docks/placement.ts`) sector grid, PRNG hashing/salts (`23, 41, 59, 79, 97, 137`), dry-land elevation gate (`h > 1.2 m`), cardinal perimeter & slope/relief filter (`<= 0.55 * radiusM`), wrecked-ring suppression, and exact O'Neill Option B glass window-strip exclusion (`resolvePadBandPairs` & `isPadOneillWindowStrip` matching `oneill.ts` odd/even `bands` parity across center + `±(radiusM + 14 m)` footprint).
   - Defaults to WeakMap-cached `@arcward/worldgen` `heightAt` while accepting injectable `groundSampler` (e.g., `syntheticHeightRaw`).
   - Zero-alloc `discoverNearestStarshipPadInto` + `evaluateStarshipPadCellInto` (wrap-safe across `s = 0 / C` and Great Ringworld `9.42e11 m`) and sorted radar helper `discoverNearbyStarshipPads`.

3. **Approach-Funnel Guidance, Wave-Off, Auto-Flare & Boost-Launch (`packages/sim/src/starship-nav/docking.ts`):**
   - `createStarshipDockingState`, `resetStarshipDockingState`, `stepStarshipDockingInto` (zero per-tick heap allocations; O(1) steady-terrain pad clearance validation with automatic full cell re-validation on terrain shift).
   - Computes wrap-safe `deltaPosS` target offset, cross-track lateral glideslope error, 24° target glideslope altitude & vertical error, explicit crosswind-drift counter-steering (`windCompSMps`, `windCompUMps`), cushioned ground-effect sink-rate scheduling, auto-level + pad-yaw alignment (clamped to `<= 0.85 rad/s` under `reducedMotion`), automatic wave-offs for `overspeed`, `overbank`, `pad-obstructed`, `underground`, and `aborted`, plus instant `requestLaunch` boost-launch release with `4.0 s` per-pad re-acquisition lockout.
   - Strict `NaN` / `±Infinity` / `-0` / `null` / throwing-sampler sanitization.

4. **Barrel & Tests (`packages/sim/src/starship-nav/index.ts`, `starship-nav.test.ts`):**
   - 9 deterministic test suites covering dry-land / ocean / shore / cliff / submerged-perimeter / wrecked-ring filters, `650 m` range cap & real `@arcward/worldgen` `heightAt`, O'Neill Option B (`bands: 6` & odd `bands: 3`) full-circumference window exclusion, wrap seam `s = 0 / C`, Great Ringworld (`C ≈ 9.42e11 m`), full closed-loop crosswind landing -> docked -> instant `launch-boost` -> cooldown cycle, all 5 wave-off modes & `reducedMotion` rate caps, hostile input sanitization, and Rule-9 `measureBudget`.

## Verification & Measurements

- `pnpm exec biome check packages/sim/src/starship-nav/`: **0 issues (5 files checked)**
- `pnpm --filter @arcward/sim exec tsc --noEmit`: **0 errors**
- `pnpm --filter @arcward/sim exec vitest run --project node src/starship-nav/`: **9/9 passed**
  - Rule-9 `measureBudget` (`1,000` active `final-flare` ticks on Great Ringworld `9.42e11 m`): **`normalisedMs = 0.562 ms`** (`rawMs = 0.562 ms`, **`0.562 µs/tick`**, `runnerFactor = 1.00`, well under the `5.0 ms` Rule-9 10x cap).
- `pnpm --filter @arcward/sim exec vitest run --project node src/index.test.ts src/worker.test.ts`: **14/14 passed**
- `node tools/check/src/cli.ts`: **all 15 repo checks passed** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest`)
- `pnpm --filter @arcward/web build`: **PASS (`953 ms`, 1,588 modules)**
