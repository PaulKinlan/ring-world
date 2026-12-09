---
id: sim-transit
title: "Under-floor tube & rim transit discovery, compressed-ride kinematics, and flicker phase"
milestone: M4
wave: 18
package: packages/sim
owns:
  - packages/sim/src/transit/**
  - packages/sim/src/index.ts
depends_on:
  - sim-core
  - worldgen-transit
  - light
  - player-controller
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 08-performance-and-observability.md
  - 13-fast-travel.md
  - 20-core-loop.md
  - 21-player-movement-and-camera.md
  - 24-streaming-and-lod.md
  - 30-accessibility.md
---

## Goal

Add the deterministic fast-travel transit runtime (`packages/sim/src/transit/**`, plan `2026-12-09-future-milestones.md` Wave M4-A, `docs/design/13-fast-travel.md`, `Refs #1303`) behind `?flags=transit`. Tracks per-world station discovery and unlock state (surface hubs, rim terminals, and buried builders' undercroft hubs unlocked on underground breach), deterministic segment repair state, smooth `s = 0` seam-safe compressed under-floor tube & rim-wall lift ride kinematics, anti-spinward weightless rim timing (`effectiveG -> 0` as tangential velocity approaches `-omega * r_eff`), and live `@arcward/light` shadow-square flicker band phase (with WCAG 2.3.1 `<= 3 Hz` visual pulse clamp). Completely inert (`0.000 ms`, zero allocations, `null` snapshot) when `?flags=transit` is inactive.

## Consumes

- From `@arcward/core` (existing, zero changes): `Condition`, `RingPos`, `RingSpec`, `TILE_BASE_M`, `deltaPosS`, `floorMod`, `normalisePos`.
- From `@arcward/worldgen` (`worldgen-transit`, existing once `#1287` merges): `TRANSIT_FLAG`, `TransitHop`, `TransitRoute`, `TransitRouteOptions`, `TransitSegmentState`, `TransitStation`, `TransitStationKind`, `findTransitRoute`, `stationById`, `stationsNear`.
- From `@arcward/light` (existing): `createLightSample`, `lightAtInto`.
- From `@arcward/obs` (existing): `obs.event` (low-frequency state-transition events only; never per-tick or raw coordinates).
- From `@arcward/perfkit` (existing devDep): `measureBudget`.

## Produces

- Exported from `packages/sim/src/transit/index.ts` and additively re-exported from `packages/sim/src/index.ts`:
  - `TRANSIT_SYSTEM_ORDER` (`128`), discovery radii (`SURFACE_DISCOVER_RADIUS_M`, `UNDERCROFT_DISCOVER_RADIUS_M`, `RIM_DISCOVER_RADIUS_M`), flicker cap (`TRANSIT_WCAG_MAX_FLICKER_HZ = 3`)
  - `TransitDiscoveryMethod`, `TransitRideDirection`, `TransitRidePhase`, `TransitFlickerSample`, `TransitRideTelemetry`, `TransitStateSnapshot`, `TransitSnapshot`, `TransitNetworkSource`, `StartTransitRideOptions`, `StartTransitRideResult`
  - Pure kinematic & flicker helpers (`packages/sim/src/transit/kinematics.ts`):
    - `transitSpinOmegaRadS(ring)` (`spinMps / radiusM` or `sqrt(g / R)`)
    - `effectiveGravityG(ring, velSpinwardMps, heightM)` (`(omega * r_eff + v_s)^2 / (r_eff * g_0)`)
    - `computeTransitDirection(ring, fromPos, toPos, isRimExpress)`
    - `sampleCompressedRidePose(ring, hopFrom, hopTo, hopFrac, fromPos, toPos, isRimHop, outPos, outLook)`
    - `sampleShadowFlickerInto(ring, absS, u, timeS, speedS_Mps, speedU_Mps, out)`
  - Per-world runtime & auto-discovered sim system (`packages/sim/src/transit/state.ts` & `system.ts`):
    - `transitEnabled(world)`, `getTransitState(world)`, `peekTransitState(world)`
    - `setTransitNetworkSource(world, source)`
    - `discoverTransitStation(world, stationId, method?)`, `discoverNearbyStations(world)`
    - `repairTransitSegment(world, fromId, toId)`, `isTransitSegmentRepaired(world, fromId, toId)`
    - `startTransitRide(world, fromId, toId, opts?)`, `abortTransitRide(world)`
    - `exportTransitSnapshot(world)`, `importTransitSnapshot(world, snapshot)`

## Steps

1. Write unit tests first (`packages/sim/src/transit/transit.test.ts`):
   - Dormancy guard: when `?flags=transit` is absent, `tick()` is O(1) (`0` worldgen queries, `0` telemetry, `getTransitState` returns `null`, `measureBudget` idle `< 0.005 ms` real / `0.05 ms` CI 10x cap).
   - Station discovery & unlock: surface hubs & rim terminals unlock within surface radius; `'buried-undercroft'` requires underground proximity (`vaultPos`) or explicit breach/survey unlock (`not` surface stroll over sea cover); snapshot round-trip restores discovered stations & repaired segments deterministically.
   - Route & repair validation: respects `brokenHops` unless repaired via `repairTransitSegment` or explicitly bypassed in explore mode (`requireDiscovered: false`, `allowBroken: true`).
   - Compressed-ride seam & elevation kinematics: crossing `s = 0` on Great/Orbital/Small rings takes the shortest signed arc (`deltaPosS`), drops into under-floor `vaultPos.h` on tube hops and climbs smoothly above rim datum (`>= 12 * H`) on rim-terminal legs, aligns camera yaw/pitch cleanly, and lands accurately at destination `surfacePos`.
   - Anti-spinward rim weightlessness: `effectiveGravityG(ring, -omega * r_eff, h) === 0` across all ring presets and custom rings; rim express ride reports `weightless: true` & `minEffectiveG === 0`.
   - Shadow-square flicker band phase: computes spatial & temporal crossing phase via `@arcward/light` across `squares`, `orbital`, and `artificial` light models, clamping `safePulseGain` when raw transit flicker exceeds `3 Hz`.
   - Non-finite / external teleport / `world.path` guards and auto-discovery verification (`packages/sim/src/core/systems.ts`).
   - Tick CPU budget via `measureBudget` (`@arcward/perfkit`): `< 0.2 ms` real active tick (`2.0 ms` CI 10x cap).
2. Implement `packages/sim/src/transit/{types,source,kinematics,state,system,index}.ts` with pre-allocated `WeakMap<World, ...>` storage (`0` per-tick allocations) and additive `packages/sim/src/index.ts` exports.
3. Verify `node tools/check/src/cli.ts`, `@arcward/sim` `typecheck`, `lint`, and Node vitest suite, plus `@arcward/web build`.

## Definition of done

- `node tools/check/src/cli.ts` passes (`layers, imports, determinism, task files, wgsl`).
- `@arcward/sim` `typecheck`, `lint`, and all Node tests pass (`?flags=transit` dormant impact `0.000 ms`, active tick `< 0.2 ms` verified via `measureBudget`).
- Zero edits to `packages/core`, `pnpm-lock.yaml`, or `style.ts`.
- Logged in `docs/log/YYYY-MM-DD-sim-transit.md`.

## Out of scope

- WebGPU compressed-ride blur/streaking, tunnel enclosure geometry, and shadow-flicker HUD vignette (`render-transit-ride`, Wave M4-A).
- Transit map/route picker UI overlay (`ui-transit`, Wave M4-A).
- Multiplayer cross-region handoff on arrival (Wave M4-B).
