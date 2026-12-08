---
id: sim-craft-bridge
title: "Sim worker craft command handlers and throttled craft telemetry (#331)"
milestone: M2
wave: 12
package: packages/sim
owns:
  - packages/sim/src/craft/**   # reducedMotion plumbing + @arcward/core craft type re-exports
  - packages/sim/src/index.ts   # additive re-exports for setCraftReducedMotion / getCraftReducedMotion
  - packages/sim/src/worker.ts   # handle setCraftTier, setCraftOptions, and emit throttled 'craft' when ?flags=craft
  - packages/sim/src/worker.test.ts
depends_on: [contract-craft, sim-flycycle-and-boost]
critical_path: false
size: S
design: [05-architecture.md, 08-performance-and-observability.md, 14-threads-and-workers.md, 30-accessibility.md]
---

## Goal

Connect `packages/sim/src/craft/` (`?flags=craft`) to the `startSimWorker` message loop
(`packages/sim/src/worker.ts`) so the main thread can switch tiers (`setCraftTier`), update
comfort settings (`setCraftOptions`), and receive bounded, transition-aware `'craft'`
telemetry (`CraftTelemetry`) without emitting any traffic or allocating craft state when
`?flags=craft` is off (`Refs #331`).

## Consumes

- `CRAFT_FLAG`, `CraftTelemetry`, `CraftTier`, `isCraftTier`, `MainToSim`
  (`setCraftTier`, `setCraftOptions`), and `SimToMain` (`craft`) from `@arcward/core`
  (`contract-craft`).
- `getCraftState`, `setCraftTier`, `peekCraftRuntime`, `getOrCreateCraftRuntime` in
  `packages/sim/src/craft/state.ts` and `system` in `packages/sim/src/craft/system.ts`.
- `startSimWorker`, `IN_TYPES`, `tickOnce`, `writeViewSnapshot`, and `sendView` in
  `packages/sim/src/worker.ts`.

## Produces

- `packages/sim/src/craft/{state,system,types}.ts` & `packages/sim/src/index.ts` (re-exported):
  - `packages/sim/src/craft/types.ts` + `packages/sim/src/index.ts` re-export `CRAFT_FLAG`,
    `CraftTier`, and `MountedCraftTier` directly from `@arcward/core` (retiring the local
    mirror once `contract-craft` merges).
  - Per-world `reducedMotion` boolean on `CraftRuntime` plus helpers
    `setCraftReducedMotion(world: World, reducedMotion: boolean): void` and
    `getCraftReducedMotion(world: World): boolean`.
  - `system.tick` passes `rt.reducedMotion` into `scratchControls.reducedMotion` before
    calling `stepCraft(...)` (replacing the hardcoded `false` placeholder).
- `packages/sim/src/worker.ts`:
  - `CRAFT_TELEMETRY_EVERY = 6` (`10 Hz` at `TICK_HZ = 60` while active).
  - Adds `'setCraftTier'` and `'setCraftOptions'` to `IN_TYPES`.
  - When `run.world.flags.has(CRAFT_FLAG)` is **false**: both inbound messages are safely
    ignored and zero `'craft'` messages are ever emitted.
  - When `run.world.flags.has(CRAFT_FLAG)` is **true**:
    - `'setCraftTier'` validates `isCraftTier(m.tier)`, calls `setCraftTier(run.world, m.tier)`,
      flushes `writeViewSnapshot(run)` + `sendView(run.world)` so the main thread's camera &
      mode stay immediately synchronized, and sends an immediate `'craft'` snapshot.
    - `'setCraftOptions'` sets `setCraftReducedMotion(run.world, m.reducedMotion)` when
      `typeof m.reducedMotion === 'boolean'` and emits an immediate `'craft'` snapshot.
    - Inside `tickOnce(r)`: emits `'craft'` immediately on `tier`, `mounted`, `boostActive`,
      or `discontinuity` changes, or every `CRAFT_TELEMETRY_EVERY` ticks while active (`tier !== 'none'`),
      keeping per-tick overhead strictly within `FRAME_BUDGET_MS.sim = 2 ms` (`< 0.10 ms` craft budget)
      and allocating zero per-tick objects on non-emit ticks.

## Steps

1. Write worker tests first in `packages/sim/src/worker.test.ts` (and `reducedMotion` unit
   test in `packages/sim/src/craft/system.test.ts`):
   - Default workers without `'craft'` flag ignore `'setCraftTier'` and never emit `'craft'`.
   - Workers with `'craft'` flag handle `'setCraftTier'` (`none` -> `suit` -> `flycycle` -> `ship` -> `none`),
     validate/ignore invalid tier payloads safely, sync `'view'` + `'craft'` immediately,
     forward `reducedMotion` via `'setCraftOptions'` to attenuate `rollRad`, and throttle
     steady-state `'craft'` telemetry to `<= 10 Hz` while emitting immediately on transitions.
2. Add `reducedMotion` runtime storage in `packages/sim/src/craft/` and wire
   `packages/sim/src/worker.ts`.
3. Run `pnpm --filter @arcward/sim test`, `pnpm --filter @arcward/sim typecheck`,
   `pnpm --filter @arcward/sim lint`, and `node tools/check/src/cli.ts`.

## Definition of done

- All `@arcward/sim` Node and browser tests, `typecheck`, `lint`, and `tools/check` pass.
- Sessions without `?flags=craft` incur zero `'craft'` messages, zero allocations, and
  unchanged worker tick behaviour.
- Reused reusable scratch payload or bounded 10 Hz telemetry never regresses `sim.tick`
  or `stepCraft` (`< 0.10 ms/tick` measured on `flycycle` and `ship`).
- Library/worker bridge with no standalone visual change (visualized through `ui-craft`);
  record this and measured tick timing in `docs/log/YYYY-MM-DD-sim-craft-bridge.md`.

## Out of scope

- `packages/core` contract edits (`contract-craft`).
- Overlay DOM panels, keybindings, and web flag wiring (`ui-craft`).
- First-person vehicle geometry/VFX (`render-craft`) and procedural craft audio.
