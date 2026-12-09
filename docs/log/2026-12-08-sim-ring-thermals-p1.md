# 2026-12-08 — `sim-ring-thermals` PR 1/2 (`packages/sim/src/thermals/**`)

**Agent:** `[antigravity gemini-4-neon-xhigh]` (initial scaffold & claim by `[antigravity hydrogen-l-tf-xhigh]`)
**Refs:** `#173` (M2 wave 14 — behind `?flags=ring-thermals`, OFF by default)
**Spec:** `docs/tasks/sim-ring-thermals.md`

## Scope (PR 1/2)
- `packages/sim/src/thermals/types.ts` — `RING_THERMALS_FLAG`, `ThermalSourceKind`, `TerminatorPhase`, `ThermalColumnKind`, `ThermalColumn`, `ThermalSample`, `GliderState`, `GliderControls`, `ThermalTuning`, `ThermalFeatureSource`.
- `packages/sim/src/thermals/tuning.ts` — provisional `DEFAULT_THERMAL_TUNING` constants matching `docs/tasks/sim-ring-thermals.md`.
- `packages/sim/src/thermals/field.ts` — allocation-free deterministic thermal field engine:
  - `createThermalSample`, `conditionStrengthFactor` (`pristine: 1.0`, `weathered: 0.85`, `failing: 0.55`, `wrecked: 0.25`).
  - `evaluateTerminatorThermal`: samples `@arcward/light`'s `lightAtInto`, `dayLengthS`, `duskDurationS`, and `dayFractionAt` across all three schemes (`squares`, `orbital`, `artificial` with `condition`, `repairedMask`, brownout-flicker immunity at steady noon/midnight, and dead-rail ember rejection), scaling cleanly by `airDensityAt` and returning exact `0` in vacuum or at/above `craftAirThicknessM`. Wraps `timeS` modulo light period and `absS` modulo `circumferenceM` so huge/negative timestamps and `s = 0` seam remain finite and continuous.
  - `collectThermalColumns`: converts prominent `'peak'`/`'ridge'` features (`score >= 0.50`) into `1.2–3.5 km` Builder Spire columns, `'waterfall'` features into localized mist updrafts, and generates deterministic periodic Rim-Cascade Mist plumes along `±widthM/2` (gated by `oceanFraction >= 0.02`, scaled by `spec.condition`, zero `ringClass` branching, self-contained FNV-1a + zero-alloc splitmix32).
  - `evaluateThermalField`: combines terminator + spire + cascade + waterfall lift via float64 `deltaPosS` across `s = 0`, outputs `dominantSource`, normalized `intensity`, `airDensity`, and stationary `effectiveG` with zero per-tick heap allocations.
- `packages/sim/src/thermals/glide.ts` — allocation-free pure MV2 glider step (`createGliderState`, `stepThermalGlide`): `10–25 m/s` airspeed, `~10:1` L/D polar sink scaled by `rotatingFrameAccel` apparent gravity (`effectiveG` unloading anti-spinward), exact Coriolis `+s` deflection on climb, tailwind terminator surge, comfort-clamped bank `rollRad` (`0.25x` under `reducedMotion`), rim/axis clearance guards, and clean ground/water touchdown disengage without bounce or `NaN`.
- `packages/sim/src/thermals/state.ts` — per-world `WeakMap` `ThermalRuntime`, `getThermalState`, `getGliderState`, `setThermalsGround`, `setThermalsReducedMotion`, `setThermalsFeatureSource`.
- `packages/sim/src/thermals/system.ts` — auto-discovered sim system (`name: 'thermals'`, `order: 125`, strictly after `player` `110` and `craft` `120`, before `survey` `200`). Fast-path inert (`0.000 ms`, zero allocations, `getThermalState(world) === null`, `getGliderState(world) === null`) when `?flags=ring-thermals` is absent; caches columns with `250 m` refresh radius; yields to `'fly'` mode, `world.path`, and `isCraftControllingView(world)` while keeping thermal telemetry live; tracks `lastEyePos` vs `view.prev` (with `player/system.ts` ground-clamp tolerance) so airborne double-jump gliding preserves velocity cleanly and disengages on teleport, touchdown, or deep-water plunge; emits only low-frequency `obs.event` lifecycle signals (`thermals.source.enter`, `thermals.glide.start`, `thermals.glide.end`).
- `packages/sim/src/thermals/thermals.test.ts` — 11 tests (verified TDD red `8 failed | 3 passed` against initial stubs before implementation, then `11 passed (11)`), using `@arcward/perfkit` `measureBudget` for the steady-state CPU budget check.
- `packages/sim/src/index.ts` — additive re-exports only (merged cleanly with `origin/main@04bae4c5`).
- Zero edits to `packages/core/**`, `pnpm-lock.yaml`, `packages/sim/src/player/**`, `packages/sim/src/craft/**`, `packages/ui/**`, or `apps/web/**` (HUD variometer & `?flags=ring-thermals` web wiring follow in PR 2/2).

## Verification & Budget Measurements
- **TDD red (against initial stubs):** `pnpm --filter @arcward/sim exec vitest run --project node src/thermals/thermals.test.ts` -> `8 failed | 3 passed (11)`.
- **Targeted thermals tests (after implementation + `origin/main@04bae4c5` merge):** `pnpm --filter @arcward/sim exec vitest run --project node src/thermals/thermals.test.ts` -> **`11 passed (11)`** (`820 ms`).
- **Steady-state CPU budget (`@arcward/perfkit` `measureBudget`, 1,000 ticks/round × 5 rounds on `presets.great` near rim cascade + spire + terminator):**
  - **`3.00–3.07 us/tick`** (runner factor `1.00`) vs **`50 us` (`0.05 ms`) real budget** (`>16x` headroom; 10× CI guard `0.50 ms`).
- **Full `@arcward/sim` Node suite:** `pnpm --filter @arcward/sim exec vitest run --project node` -> **`26 passed | 1 skipped (27)`** files, **`234 passed | 1 skipped (235)`** tests (`3.36 s`; 1 pre-existing skip in `src/water/capture.test.ts`).
- **`@arcward/sim` headless Chromium browser tests (`chromium-isolated`):** `pnpm --filter @arcward/sim exec vitest run --project chromium-isolated` -> **`1 passed (1)`** file, **`3 passed (3)`** tests (`3.68 s`).
- **Workspace checks & lint/typecheck:**
  - `node tools/check/src/cli.ts` -> `repo checks passed: layers, imports, determinism, task files, wgsl`.
  - `pnpm biome check packages/sim/src/thermals/ packages/sim/src/index.ts` -> `Checked 8 files ... No fixes applied` (`0` errors, `0` warnings).
  - `pnpm turbo run typecheck lint --force` -> **`52 successful, 52 total`** (`5.304 s`).
  - `pnpm --filter @arcward/web build` -> **`456 modules` built in `626 ms`**.
