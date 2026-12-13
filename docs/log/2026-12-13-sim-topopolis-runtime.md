# Session log: sim-topopolis-runtime lazy system

- Date: 2026-12-13
- Branch: `antigravity/sim-topopolis-runtime`
- Base: `antigravity/topopolis-biosphere-engine` (`54c88c34`, stacked PR 2)

## What changed
Added the lazy, flag-gated `topopolis-sim` runtime system under `packages/sim/src/topopolis-sim/`:
- `types.ts`: `TOPOPOLIS_SIM_FLAG = 'topopolis-sim'`, `TOPOPOLIS_SIM_ORDER = 54`, `TOPOPOLIS_SIM_MAX_LOCAL_ENTITIES = 96`, `TOPOPOLIS_SIM_LOCAL_RADIUS_M = 600`, local entity kind identifiers, SoA typed-array buffer, and telemetry snapshot interfaces.
- `local.ts`: zero-allocation fixed-capacity 96-slot SoA local entity updater within 600 m of `world.view.pos` (amphibious cohorts, sailing catamarans and draft-herbivore paddlewheel barges advected by live counter-flowing impeller lane currents, dusk/nocturnal apex predators activated on night/dim baffle phases, enforcement patrols, gorge maintenance drones, and architectural landmark nodes).
- `state.ts`: WeakMap per-world runtime with strict `0.000 ms` early return when dormant or when `world.ring` is not `'topopolis-v1'`, frame-sliced macro stepping of `TopopolisBiosphereState`, optional `EcologyGrid` damage propagation when `?flags=ecology` is co-enabled, and scenario/control/time-jump helpers.
- `system.ts` & `public.ts`: system registration at `order: 54` and public exports.
- Registered `'topopolis-sim': { flag: 'topopolis-sim' }` in `packages/sim/src/core/systems-lazy.ts` and regenerated `packages/sim/src/index.ts`.
- `topopolis-sim.test.ts`: verified dormant `0.000 ms` on flag-off / open-ring worlds, 96-slot SoA bounds and alternating lane current advection, `EcologyGrid` stress coupling, and tick latency.

## Measurements & Verification
- `@arcward/perfkit` `measureBudget`: `0.0340 ms/tick` normalised (raw `0.1203 ms`, budget `0.5000 ms/tick`).
- `topopolis-sim.test.ts` (4/4) & `systems-lazy.test.ts` (7/7): passed in `3.84 s`.
- Repo checks and full `pnpm check`: run on commit head before push.
