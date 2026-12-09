# 2026-12-09 — Ringworld Feline Sky-Rider Patrol Encounters & Adaptive Wingman Escort (`packages/sim/src/sky-riders/`)

- **Agent / Model:** Antigravity (`player-controller`, model `auto`)
- **Branch:** `antigravity/feat-sim-sky-rider-encounters-and-escort`
- **Owned files:**
  - `packages/sim/src/sky-riders/types.ts`
  - `packages/sim/src/sky-riders/escort.ts`
  - `packages/sim/src/sky-riders/index.ts`
  - `packages/sim/src/sky-riders/sky-riders.test.ts`
  - `docs/log/2026-12-09-feat-sim-sky-rider-encounters-and-escort.md`
  (`0` edits to `packages/sim/src/index.ts`, `packages/core`, lockfile, or workflows.)

## What was built

Pure deterministic simulation brain for **Larry Niven's Ringworld Feline Sky-Rider Patrol Encounters & Adaptive Wingman Escort** (`0` `Math.random`, `0` `Date.now`, `0` raw `performance.now()`, `0` per-tick heap allocations in `stepSkyRiderEncountersInto`):

1. **Deterministic Regional Patrol Seeding & Habitat Guards (`escort.ts`, `types.ts`):**
   - Strictly dormant (`encounterState = 'dormant'`, `0` active riders) on airless/thin-atmosphere (`density <= 0.05`) or wrecked (`condition === 'wrecked'`) habitats.
   - Deterministically seeds 3-to-5-rider patrol squads per regional 2.4 km corridor cell around the player using a pure SplitMix32 uint32 mixer with wrapped-cell hysteresis (`wrappedCellDist >= 2`) so patrolling squads never pop across cell or `s = 0 / C` seams.
   - Enforces `>= 35 m` clearance above `Math.max(0, groundH)` (compatible with both `@arcward/worldgen` `heightAt` and injected `syntheticHeightRaw` samplers), `<= 0.80 * R` O'Neill cylinder ceiling, and strict O'Neill Option B glass window-strip exclusion matching `packages/render/src/sky/oneill.ts` odd/even `bands` parity (`bands: 6` & `bands: 3` -> 3 land/window pairs).
2. **Interactive Encounter State Machine (`patrol -> greet -> escort -> race -> disperse`):**
   - Approaching within `< 450 m` in airborne modes (`flycycle`, `ship`, `fly`) triggers `'greet'` with synchronized wing-rock waving (`wingRockIntensity`), then slots into adaptive **V-formation wingman escort** (`±18..40 m` lateral flanking offsets, smooth heading/bank/speed matching).
   - Accelerating `>= 120 m/s` shifts wingmen into tight canyon `'race'` formation (hysteresis exit `< 95 m/s`).
   - Sheds cleanly into coordinated peel-off `'disperse'` when the player lands (`playerGrounded` or `playerAglM < 4 m`), enters caves (`playerUnderground`), crosses onto an O'Neill Option B glass window strip, or outruns wingmen past supersonic speed (`>= 320 m/s`), returning to `'patrol'` after `3.0 s`.
   - `reducedMotion` gently caps wingman banking (`<= 0.14 rad`) and wing-rock amplitudes.
3. **Zero-Alloc Render & Audio Telemetry (`stepSkyRiderEncountersInto`):**
   - Writes directly into fixed-capacity pre-allocated buffers (`riderPosF64` stride-4 `[ts0, s, u, h]`, `riderPoseF32` stride-8 `[velS, velU, velH, yaw, pitch, bank, wingRock, roleCode]`, `riderIds`) ready for `SkyRidersPass`.
   - Computes wrap-safe `nearestRiderDistM`, signed `closingSpeedMps`, stereo `riderAzimuthPan` (`[-1, 1]`), `wingRockIntensity`, and `harmonicChoirIntensity` (`[0, 1]`) ready for `ManeuverAudioEngine`'s flycycle harmonic choir.

## Verification & Measurements

- `pnpm exec biome check packages/sim/src/sky-riders/` — PASS (4 files, 0 warnings/errors)
- `pnpm --filter @arcward/sim exec tsc --noEmit` — PASS (0 errors)
- `pnpm --filter @arcward/sim exec vitest run --project node src/sky-riders/` — PASS (1/1 file, 6/6 tests)
  - Perfkit `measureBudget` (`rounds: 7, warmups: 3, pauseMs: 10`, `runnerFactor = 1.00`): `stepSkyRiderEncountersInto` (1,000 zero-alloc ticks): **`1.753 ms`** (`~1.75 us/tick`, `< 5.0 ms` Rule-9 `10x` CI cap).
- `node tools/check/src/cli.ts` — PASS (all repo checks)
- `pnpm --filter @arcward/web run build` — PASS
