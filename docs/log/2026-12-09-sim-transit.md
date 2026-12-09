# 2026-12-09 — `sim-transit` (`#1303`, Wave M4-A, `?flags=transit`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/feat-sim-transit`
- **Issue:** `#1303` (staged against in-flight `#1262` / `PR #1287` `worldgen-transit`)

## What was built

- Authored task specification [docs/tasks/sim-transit.md](../tasks/sim-transit.md).
- Implemented deterministic fast-travel runtime under `?flags=transit` in `packages/sim/src/transit/**`:
  - `types.ts`: `TRANSIT_FLAG`, `TRANSIT_SYSTEM_ORDER` (`128`), discovery radii (`SURFACE_DISCOVER_RADIUS_M = 140`, `UNDERCROFT_DISCOVER_RADIUS_M = 16`, `RIM_DISCOVER_RADIUS_M = 180`), `TRANSIT_WCAG_MAX_FLICKER_HZ = 3`, telemetry/snapshot types, and temporary local mirror of `worldgen-transit` topology interfaces until `PR #1287` lands.
  - `source.ts`: canonical undirected `transitSegmentKey` helper and isolated `EMPTY_TRANSIT_SOURCE` fallback pending `@arcward/worldgen` merge.
  - `kinematics.ts`: `transitSpinOmegaRadS`, `effectiveGravityG` (`(omega * r_eff + v_s)^2 / (r_eff * g_0)` verifying exact `0 g` weightlessness at `-omega * r_eff`), `computeTransitDirection`, `computePhysicalCarriageSpeedMps`, C2-continuous `s = 0` seam-safe `sampleCompressedRidePose`, and zero-allocation `@arcward/light` `sampleShadowFlickerInto` (with `<= 3 Hz` / `<= 1.5 Hz` reduced-motion WCAG 2.3.1 pulse safety clamp).
  - `state.ts` & `system.ts`: `WeakMap<World, TransitRuntime>` storage, movement-gated nearby station discovery (requiring underground vault proximity for `'buried-undercroft'`), repair tracking, deterministic JSON-safe `exportTransitSnapshot`/`importTransitSnapshot`, external teleport/`world.path` abort guards, clean `'fly'` handover override while in evacuated tube/rim rides (restoring previous `view.mode` on arrival/abort), and transition-only `obs.event` logging.
  - `index.ts` & additive alphabetical re-exports in `packages/sim/src/index.ts`.
  - TDD unit & budget test suite `packages/sim/src/transit/transit.test.ts`.

## Measurements

Captured on `antigravity/feat-sim-transit` via `@arcward/perfkit` `measureBudget`:

- `dormantTick` (`?flags=transit` absent, 200-tick batches): **`0.000063 ms/tick`** normalised (`raw = 0.000063 ms/tick`, `factor = 1.00`, budget `< 0.005 ms`, CI 10x limit `< 0.05 ms`).
- `activeRideTick` (anti-spinward rim express ride on Great Ring, 50-tick batches): **`0.004883 ms/tick`** normalised (`raw = 0.005903 ms/tick`, `factor = 1.21`, budget `< 0.2 ms`, CI 10x limit `< 2.0 ms`).

## Checks verified

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/sim typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/sim lint`: PASS (`133/133` files, `0` warnings)
- `pnpm --filter @arcward/sim exec vitest run --project node`: `31 passed | 1 skipped (32)` (`274 passed | 1 skipped (275)`), including `8/8` in `src/transit/transit.test.ts`
- `pnpm -s turbo run typecheck lint --affected`: `4/4` PASS
- `pnpm --filter @arcward/web build`: PASS (`530` modules in `943 ms`)
