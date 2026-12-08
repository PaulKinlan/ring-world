# 2026-12-08 — Fix `#798`: Player capsule / craft / water tick handoff (`packages/sim`)

**Tool / model:** Antigravity (`hydrogen-l-tf-xhigh`)
**Issue:** #798 (`found`, `bug`, `size-S`)
**Branch:** `antigravity/fix-798-player-craft-handoff`

## Problem found

While auditing `player-controller` and `sim-flycycle-and-boost` after `#785`:

1. `packages/sim/src/player/system.ts` (`order: 110`) kept stepping `stepCapsule`, `waterStep`, and `posChangedExternally` every walk tick while `?flags=craft` (`craft/system.ts`, `order: 120`) owned `world.view.pos` (`flycycle`, `ship`, or `suitDashActive`), wasting capsule physics and potentially mutating `WaterState` / `view.prev.h` (causing false teleport resets in `craft/system.ts`).
2. `packages/sim/src/craft/system.ts` allowed `suit` mid-air dash ignition while swimming (`WaterState.mode === 'swim'`) and kept `suitDashActive` running down to the seabed on deep-water plunge instead of handing smoothly back to swim.
3. `mountCraft` (`packages/sim/src/craft/state.ts`) left stale `WaterState` immersion active on mount, and `applyDebugHop` `case 'ground'` (`packages/sim/src/worker.ts`) did not dismount mounted craft.

## Planned changes & verification

- Add `packages/sim/src/craft/control.ts` (`setCraftControllingView` / `isCraftControllingView`) and pause `player/system.ts` whenever craft owns the view.
- Guard `suit` dash against underwater swim ignition and hand deep-water suit plunges back to swim cleanly; clear `WaterState` in `mountCraft`; dismount mounted craft in `applyDebugHop` `case 'ground'`.
- Write regression tests first in `packages/sim/src/craft/system.test.ts`, `packages/sim/src/player/system.test.ts`, and `packages/sim/src/worker.test.ts`.
