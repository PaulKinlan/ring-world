# 2026-12-09 — Flycycle & Starship Aerial Gate Race Circuit + Ghost Split Telemetry Engine

- **Agent:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/feat-sim-ring-race-circuit-and-ghost-telemetry`
- **Scope:** Pure, deterministic aerial gate race circuit generator and zero-allocation race/ghost telemetry engine in `packages/sim/src/race-circuit/` (0 edits to `packages/sim/src/index.ts`, `packages/core`, lockfile, or workflows).

## What was built

1. **Types & Reusable Scratch Constructors (`packages/sim/src/race-circuit/types.ts`):**
   - Archetypes: `'coastal-skimmer' | 'canyon-slalom' | 'arch-sprint'`.
   - Constants: `RACE_MIN_GATES = 8`, `RACE_MAX_GATES = 14`, `RACE_MIN_CLEARANCE_M = 22`, `RACE_CYLINDER_MAX_ALT_FRAC = 0.82`, `RACE_CYLINDER_MAX_U_FRAC = 0.38`, `RACE_TELEPORT_GUARD_M = 1_500`, `RACE_MAX_GHOST_SAMPLES = 2_048`, `RACE_GHOST_SAMPLE_INTERVAL_S = 0.1`.
   - Compact fixed-capacity `RaceGhostTrack` backed by `Float64Array` `[ts0, s, u, timeS]` (preserving sub-millimetre tile-relative precision on Great Rings up to `9.42e11 m`) + `Float32Array` `[hM, yawRad, pitchRad, speedMps]`, plus zero-alloc scratch constructors (`createRaceGhostTrack`, `createEmptyRaceGhostSample`, `createEmptyRaceStepResult`).

2. **Deterministic Course Generator (`packages/sim/src/race-circuit/courses.ts`):**
   - `generateRaceCourse` & `generateAllRaceCourses` produce 3 bit-identical procedural circuits per ring seed with zero `Math.random`, `8–14` wrap-safe 3D boost-gate hoops, unit forward normals, `>= 22 m` clearance above land or sea level (`Math.max(0, groundH) + 22`, defaulting to `@arcward/worldgen` `heightAt` with an injectable `groundSampler`), and calibrated Gold / Silver / Bronze par times.
   - `resolveRaceBandPairs` & `isRaceOneillWindowStrip` match `packages/render/src/sky/oneill.ts` odd/even `bands` parity (`bands = 6 -> 3` pairs, odd `bands = 3 -> 3` pairs, `bands <= 1` or open rings `-> 0`). On Option B banded cylinders, courses route along sunlit Land Strip axial valleys strictly inside `[0.06, 0.44]` land phase (`isRaceOneillWindowStrip === false`), enforcing `h <= 0.82 * R` and `|u| <= 0.38 * W`.

3. **Zero-Allocation Race State, Gate-Plane Crossing & Ghost Playback (`packages/sim/src/race-circuit/engine.ts`):**
   - `createRaceCircuitState`, `resetRaceRun`, `abortRaceRun`, `evaluateRaceMedal`, `sampleGhostAtInto`, and `stepRaceCircuitInto`.
   - Wrap-safe `deltaPosS` forward gate-plane intersection (`d0 <= 0 && d1 >= 0`, sub-tick `alpha` timestamping, hoop radius check), sequential gate ordering, `> 1,500 m` teleport/antipode guard (`teleportedSkipped`), live sector split deltas vs par & personal best, next-gate bearing/relative-bearing/elevation guidance, and compact 10 Hz PB ghost recording with binary-search wrap-safe playback interpolation (shortest-angle yaw across `±π` and `normalisePos`-matched tile carry across `s = 0 / C`).
   - Strict `NaN` / `±Infinity` / `-0` / `null` input sanitization throughout.

4. **Barrel & Tests (`packages/sim/src/race-circuit/index.ts`, `race-circuit.test.ts`):**
   - 10 deterministic test cases covering all 3 archetypes, negative-ocean and alpine (`+6,500 m`) clearance, O'Neill Option B (`bands: 6` & odd `bands: 3`) window exclusion + Option A cylinder corridor caps, wrap seam `s = 0 / C`, Great Ringworld (`C ≈ 9.42e11 m`) precision, sequential order / backwards-pass / radius-miss / teleport-antipode guards, sector splits / medals / PB persistence / live ghost playback, hostile input sanitization, and Rule-9 `@arcward/perfkit` `measureBudget`.

## Verification & Measurements

- `pnpm exec biome check packages/sim/src/race-circuit/`: **0 issues (5 files checked)**
- `pnpm --filter @arcward/sim exec tsc --noEmit`: **0 errors**
- `pnpm --filter @arcward/sim exec vitest run --project node src/race-circuit/`: **10/10 passed**
  - Rule-9 `measureBudget` (`1,000` consecutive active `stepRaceCircuitInto` ticks on Great Ringworld with live PB ghost binary-search interpolation): **`normalisedMs = 0.538 ms`** (`rawMs = 0.538 ms`, **`0.538 µs/tick`**, `runnerFactor = 1.00`, well under the `5.0 ms` Rule-9 10x cap).
- `pnpm --filter @arcward/sim exec vitest run --project node src/index.test.ts src/worker.test.ts`: **14/14 passed**
- `node tools/check/src/cli.ts`: **all 15 repo checks passed** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest`)
- `pnpm --filter @arcward/web build`: **PASS (`2.24 s`, 1,567 modules)**
