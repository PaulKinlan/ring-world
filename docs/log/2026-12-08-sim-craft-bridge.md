# 2026-12-08 — `sim-craft-bridge`: Worker craft command handlers & 10 Hz telemetry (`Refs #331`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh`) (`@light`)
- **Task spec:** [`docs/tasks/sim-craft-bridge.md`](../tasks/sim-craft-bridge.md) (`wave: 12`, `Refs #331`)
- **Depends on:** `contract-craft` (`#800`, merged `88c5f7c`), `sim-flycycle-and-boost` (`#615`), and `#798` (`#799`, merged `6bbb61b`)
- **Branch:** `antigravity/feat-331-sim-craft-bridge`

## What I built

Connected `@arcward/sim`'s personal craft runtime (`packages/sim/src/craft/**`) to `startSimWorker` (`packages/sim/src/worker.ts`) using the additive `@arcward/core` contracts from `contract-craft` (`#800`):

- **Shared contract re-exports (`packages/sim/src/craft/types.ts`, `packages/sim/src/index.ts`):**
  - Replaced local `CRAFT_FLAG`, `CraftTier`, and `MountedCraftTier` definitions in `packages/sim/src/craft/types.ts` with direct re-exports from `@arcward/core`.
  - Exported `setCraftReducedMotion`, `getCraftReducedMotion`, and `CRAFT_TELEMETRY_EVERY` from `packages/sim/src/index.ts`.
- **Per-world `reducedMotion` comfort plumbing (`packages/sim/src/craft/state.ts`, `packages/sim/src/craft/system.ts`):**
  - Added `reducedMotion: boolean` (`false` default) to `CraftRuntime` with `setCraftReducedMotion(world, reducedMotion)` and `getCraftReducedMotion(world)`.
  - Wired `rt.reducedMotion` into `scratchControls.reducedMotion` across all `stepCraft` paths (`suit` dash, `suit` idle->dash ignition, and mounted `flycycle` / `ship` ticks) so enabling `reducedMotion` attenuates comfort banking roll (`REDUCED_MOTION_ROLL_SCALE = 0.25`) while keeping `stepCraft` pure.
  - Cleared `state.discontinuity = false` on `state.tier === 'none'` ticks in `craft/system.ts` so dismount / tier-clear transitions act strictly as single-tick cues rather than staying latched.
- **Worker message & throttled telemetry bridge (`packages/sim/src/worker.ts`):**
  - Added `CRAFT_TELEMETRY_EVERY = 6` (`10 Hz` at `TICK_HZ = 60`) and registered `'setCraftTier'` and `'setCraftOptions'` in `IN_TYPES`.
  - Strictly gated behind `world.flags.has(CRAFT_FLAG)`: sessions without `?flags=craft` ignore craft commands safely and emit zero `'craft'` messages (`0` allocations).
  - Under `?flags=craft`, `'setCraftTier'` validates `isCraftTier(m.tier)`, calls `setCraftTier(run.world, m.tier)`, immediately flushes `writeViewSnapshot(run)` + `sendView(run.world)` + `'craft'` telemetry, and resets the replay anchor cleanly; `'setCraftOptions'` updates `setCraftReducedMotion` for boolean `reducedMotion` values without overwriting on non-boolean payloads and emits an immediate `'craft'` snapshot.
  - Inside `tickOnce(r)`, emits `'craft'` immediately on `tier`, `mounted`, `boostActive`, or `discontinuity` changes, and otherwise throttles steady-state active craft telemetry (`tier !== 'none'`) to once per `CRAFT_TELEMETRY_EVERY` ticks with zero per-tick object allocations on non-emit ticks or while `'none'`.
- **Tests written first (`packages/sim/src/craft/system.test.ts`, `packages/sim/src/worker.test.ts`):**
  - Added `reducedMotion` roll attenuation checks (`flycycle` & `ship`), full `stepWorld` craft tick overhead budget check, `?flags=craft` off-gate checks, invalid-tier rejection, full `none` -> `suit` -> `flycycle` -> `ship` -> `none` lifecycle + `debugHop` `'ground'` transition telemetry, `reducedMotion` persistence across tier swaps, and 10 Hz / transition boost / teleport emit tests.

## Visual & GPU applicability

Library and worker message bridge only — no standalone visible page change (craft HUD and `?flags=craft` browser integration arrive in `ui-craft` PR 2/2). No GPU shaders or render passes touched.

## Verification & measurements

All checks run on final code after merging `origin/main@6bbb61b`:

- `pnpm exec biome check packages/sim/src/`: PASS (`69` files, `0` errors)
- `pnpm turbo run typecheck --force`: PASS (`25/25` packages in `2.914 s`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/sim exec vitest run --project node`: PASS (`20/21` files passed, `1` pre-existing skipped `water/capture.test.ts`, `171/172` tests passed, `1` skipped)
  - Isolated `src/craft/system.test.ts` (`stepWorld` full-system `reducedMotion + boost`, `1,000` ticks mean):
    - `flycycle`: **`24.49 us/tick`** (`0.024 ms`) vs `< 0.10 ms` craft budget (`FRAME_BUDGET_MS.sim = 2 ms`)
    - `ship`: **`40.27 us/tick`** (`0.040 ms`) vs `< 0.10 ms` craft budget (`FRAME_BUDGET_MS.sim = 2 ms`)
  - Pure `stepCraft` (`10k` ticks mean in `step.test.ts`): `flycycle = 1.15 us`, `ship = 0.95 us`
- `pnpm --filter @arcward/sim exec vitest run --project chromium-isolated --project chromium-copied`: PASS (`worker.browser.test.ts` `1/1` file, `3/3` tests in `4.46 s`)
- `pnpm --filter @arcward/web build`: PASS (verified before PR push)
