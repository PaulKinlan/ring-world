# 2026-12-09 fix-sim-craft-physics-guards

Tool: Antigravity (`worldgen-terrain`, Claude Opus 5.5). Branch: `antigravity/fix-sim-craft-physics-guards`.
Coordinator brief: board `#5084`, task 2, with `packages/sim/src/player/` dropped per `#5145`
(external PR #2201 covers it).

## What changed

Scope is `packages/sim/src/craft/{step,state,system}.ts` plus a new
`packages/sim/src/craft/guards.test.ts`. `public.ts`, `index.ts`, `packages/core`, `physics.ts`,
`wasm.ts` and the WAT kernel are untouched. Every guard only acts on input that used to throw or
corrupt state; finite, valid input keeps its exact outputs (the existing `step.test.ts`,
`wasm.test.ts` and `system.test.ts` parity checks still pass unchanged).

`step.ts`
- `MAX_CRAFT_STEP_DT_S = 0.25`. `stepCraft`, `stepCraftTs` and `stepCraftTrajectory` clamp
  the tick to it. The fixed tick is 1/60 s. On a host stall (tab sleep, debugger) the
  flycycle hover spring could not be kept stable: its substeps are capped at 16, so
  `omega * dt` stayed large and the craft was flung. `stepCraft` clamps before dispatch, so
  the WASM kernel and the TS reference integrate the same tick.
- `MAX_CRAFT_TRAJECTORY_TICKS = 65,536` caps `stepCraftTrajectory{,Ts}`. Without it, a huge
  `ticks` value looped for as long as it said.
- `isCraftTier()`: a corrupted tier, or a prototype key such as `'toString'`, now steps as
  `'none'` instead of reading `tuning[tier] === undefined` and throwing.
- A custom tuning that has no own object for the tier falls back to `DEFAULT_CRAFT_TUNING`
  (on both the TS and the WASM paths).
- Missing or non-object `controls` count as neutral. A missing `ring`, `state` or
  `state.pos` makes the call a no-op.
- `sampleCraftSupport` tolerates `water.waterAt` returning nothing. The suit sweep tolerates
  `ground.sweepCapsule` returning nothing or a hit without `pos`.

`state.ts`
- `mountCraft` ignores tiers other than `'flycycle'` and `'ship'`. Before, a bad tier read
  undefined tuning and wrote NaN into `view.pos`.
- `setCraftTier` ignores anything that is not a craft tier.

`system.ts`
- A corrupted runtime tier drops to `'none'` on tick instead of reading undefined mounted
  tuning.
- `plungedIntoDeepWater` tolerates `waterAt` returning nothing.
- Suit walking resets a non-finite capacitor `energy` to `1` and a non-finite or negative
  `rechargeDelayS` to `0`. NaN fails every comparison, so before this the suit could never
  dash again.

## Tests

`guards.test.ts` has 10 tests. Nine of them fail on `origin/main`'s `step.ts`, `state.ts` and
`system.ts`. The tenth is a pure `isCraftTier` truth table, which I could only check against a
local shim, because the function does not exist on `main`. All 10 pass on this branch.

## Checks (after the final edit)

- `biome check packages/sim/src/craft/`: 23 files, no fixes.
- `@arcward/sim tsc --noEmit`: pass.
- `pnpm --filter @arcward/sim test` (Node plus the Chromium worker): 48 files passed, 1
  skipped (49). 394 tests passed, 1 skipped (395). The skip is `src/water/capture.test.ts`,
  outside this change.
- `node tools/check/src/cli.ts`: pass.
- `turbo run typecheck lint --affected`: 40/40.
