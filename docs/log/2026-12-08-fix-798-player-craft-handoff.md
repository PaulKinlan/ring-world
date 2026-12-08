# 2026-12-08 — Fix `#798`: Player capsule / craft / water tick handoff (`packages/sim`)

**Tool / model:** Antigravity (`hydrogen-l-tf-xhigh`)
**Issue:** #798 (`found`, `bug`, `size-S`)
**Branch:** `antigravity/fix-798-player-craft-handoff`

## What changed

- [`packages/sim/src/craft/control.ts`](../../packages/sim/src/craft/control.ts): added a lightweight `WeakSet<World>` ownership flag (`setCraftControllingView` / `isCraftControllingView`) isolated from `craft/state.ts` and `player/system.ts` to avoid circular imports while letting `player` (`order: 110`) know whether `?flags=craft` owns `world.view.pos`.
- [`packages/sim/src/player/system.ts`](../../packages/sim/src/player/system.ts): pauses `player` capsule stepping (`waterStep`, `stepCapsule`, `resetCapsule`, and `view.prev.h` lifting) whenever `isCraftControllingView(world)` is `true`, clearing capsule velocities and resetting `rt.hasLastEye = false` so dismount/touchdown re-syncs cleanly without zeroing or fighting craft physics (`0` redundant `sweepCapsule` calls while mounted).
- [`packages/sim/src/craft/state.ts`](../../packages/sim/src/craft/state.ts): syncs `setCraftControllingView` across `mountCraft`, `dismountCraft`, and `setCraftTier`, and resets stale immersion via `dryWaterState(getWaterState(world))` on `mountCraft`.
- [`packages/sim/src/craft/system.ts`](../../packages/sim/src/craft/system.ts): blocks `suit` mid-air jet dash ignition while swimming (`WaterState.mode === 'swim'`) so pressing `Space` to rise underwater never fires a suit dash, prevents arming `wasAirborne` while swimming, dries `WaterState` on valid mid-air ignition, and hands `suitDashActive` deep-water plunges (`depthM > SWIM_DEPTH_M && pos.h <= surfaceM - 0.5 && velH <= 0`) cleanly back to `player`/`waterStep` swim instead of falling to the seabed.
- [`packages/sim/src/craft/physics.ts`](../../packages/sim/src/craft/physics.ts): safely reads `ring.atmosphere?.density ?? 0` for partial `RingSpec` fixtures.
- [`packages/sim/src/worker.ts`](../../packages/sim/src/worker.ts): dismounts active mounted craft (`dismountCraft(world)`) before `placePlayer` in `applyDebugHop` `case 'ground'`.
- Regression tests added first (observed 4/4 failing before fix, 4/4 passing after fix):
  - `packages/sim/src/craft/system.test.ts`: `flycycle` pause of `player`/`waterStep` + stale swim reset on mount + suit dash underwater swim block + deep-water plunge handoff.
  - `packages/sim/src/player/system.test.ts`: zero `sweepCapsule` calls while `mountCraft('flycycle')` owns view + clean resume on `dismountCraft`.
  - `packages/sim/src/worker.test.ts`: `debugHop` `{ kind: 'ground' }` cleanly dismounts mounted craft and stays grounded in `'walk'` mode.

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm exec biome check packages/sim/src/ docs/log/2026-12-08-fix-798-player-craft-handoff.md`: `69` files, `0` errors.
- `pnpm --filter @arcward/sim exec tsc --noEmit -p tsconfig.json`: PASS.
- `pnpm --filter @arcward/sim exec vitest run --project node`: `20` passed, `1` skipped (`capture.test.ts`), `166` passed / `1` skipped (`2.59 s`; `player controller tick (hilly ground): 22.78 us`, `stepCraft 10k ticks mean: flycycle=0.98 us, ship=0.83 us`).
- Pending: full `@arcward/sim` Chromium isolated/copied tests + `TURBO_SCM_BASE=origin/main pnpm check` under serialized Mac Chromium slot.
