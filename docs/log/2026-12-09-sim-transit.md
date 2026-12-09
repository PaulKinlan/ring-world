# 2026-12-09 — `sim-transit` (`#1303`, Wave M4-A, `?flags=transit`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/feat-sim-transit` (`PR #1327`)
- **Issue:** `#1303` (consumes `#1262` / `PR #1287` `worldgen-transit`, merged on `main`)

## What was built

- Authored task specification [docs/tasks/sim-transit.md](../tasks/sim-transit.md).
- Implemented deterministic fast-travel runtime under `?flags=transit` in `packages/sim/src/transit/**`:
  - `types.ts`: re-exports `TRANSIT_FLAG`, `TransitStation`, `TransitStationKind`, `TransitSegmentState`, `TransitHop`, `TransitRoute`, `TransitRouteOptions` directly from `@arcward/worldgen`; defines `TRANSIT_SYSTEM_ORDER` (`128`), discovery radii (`SURFACE_DISCOVER_RADIUS_M = 140`, `UNDERCROFT_DISCOVER_RADIUS_M = 16`, `RIM_DISCOVER_RADIUS_M = 180`), `TRANSIT_WCAG_MAX_FLICKER_HZ = 3`, telemetry, and JSON snapshot interfaces.
  - `source.ts`: canonical undirected `transitSegmentKey` helper and `WORLDGEN_TRANSIT_SOURCE` delegating `stationsNear`, `stationById`, and `findTransitRoute` directly to `@arcward/worldgen` via `sharedRingContext(spec)`.
  - `kinematics.ts`: `transitSpinOmegaRadS`, `effectiveGravityG` (`(omega * r_eff + v_s)^2 / (r_eff * g_0)` verifying exact `0 g` weightlessness at `-omega * r_eff`), `computeTransitDirection`, `computePhysicalCarriageSpeedMps`, C2-continuous `s = 0` seam-safe `sampleCompressedRidePose`, and zero-allocation `@arcward/light` `sampleShadowFlickerInto` (with `<= 3 Hz` / `<= 1.5 Hz` reduced-motion WCAG 2.3.1 pulse safety clamp).
  - `state.ts` & `system.ts`: `WeakMap<World, TransitRuntime>` storage, movement-gated nearby station discovery (requiring underground vault proximity for `'buried-undercroft'`), repair tracking, deterministic JSON-safe `exportTransitSnapshot`/`importTransitSnapshot`, external teleport/`world.path` abort guards, clean `'fly'` handover override while in evacuated tube/rim rides (restoring previous `view.mode` on arrival/abort), and transition-only `obs.event` logging.
  - `index.ts` & additive alphabetical re-exports in `packages/sim/src/index.ts`.
  - Unit, integration, & budget test suite `packages/sim/src/transit/transit.test.ts` (including end-to-end live `@arcward/worldgen` topology + route ride without mocks).

## Measurements

Captured on `antigravity/feat-sim-transit` (post `#1287` merge + `@arcward/worldgen` wiring) via `@arcward/perfkit` `measureBudget`:

- `dormantTick` (`?flags=transit` absent, 200-tick batches): **`0.000077 ms/tick`** isolated (`0.000118 ms/tick` under parallel suite load, `factor = 1.00`, budget `< 0.005 ms`, CI 10x limit `< 0.05 ms`).
- `activeRideTick` (anti-spinward rim express ride on Great Ring, 50-tick batches): **`0.003883 ms/tick`** isolated (`0.005187 ms/tick` under parallel suite load, `factor = 1.00`, budget `< 0.2 ms`, CI 10x limit `< 2.0 ms`).

## Checks verified

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/sim typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/sim lint`: PASS (`133/133` files, `0` warnings)
- `pnpm --filter @arcward/sim exec vitest run --project node`: `31 passed | 1 skipped (32)` (`275 passed | 1 skipped (276)`), including `9/9` in `src/transit/transit.test.ts`
- `pnpm -s turbo run typecheck lint --affected`: `4/4` PASS
- `pnpm --filter @arcward/web build`: PASS (`475 ms`)
