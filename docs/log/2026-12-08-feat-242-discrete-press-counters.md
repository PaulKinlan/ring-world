# 2026-12-08 — Wire discrete InputSnapshot press counters (#242)

- **Agent:** `[antigravity auto]` (`ui-craft` swarm worker)
- **Branch:** `antigravity/feat-242-discrete-press-counters` (from `origin/main` `5060c7b`, after `PR #435` `18134ed0` landed the additive `jumpPresses`, `flyTogglePresses`, and `surveyPresses` fields on `InputSnapshot`)
- **Closes:** #242

## What changed

### `@arcward/input`
- Removed `packages/input/src/tap-latch.ts`, `packages/input/src/tap-latch.test.ts`, their re-exports in `packages/input/src/index.ts`, `InputOptions.tapLatchMs`, and all latch timer/clock plumbing in `packages/input/src/capture.ts` (grep verified zero consumers outside `packages/input`).
- In `press()` (`packages/input/src/capture.ts`), on each unheld-to-held (`prev === 0`) action transition (covering keyboard, mouse bindings, gamepad polling, and virtual touch actions uniformly, while ignoring key repeats and extra simultaneously bound keys), incremented the matching wrapping `uint32` counter (`state.jumpPresses`, `state.flyTogglePresses`, or `state.surveyPresses` masked with `>>> 0`).
- Kept `state.buttons` strictly equal to the live held mask so releasing `Space` in fly mode (or while swimming) ends upward ascent immediately with zero sub-25 ms tap extension.
- Kept the three monotonic press counters intact across `releaseAll()`, `blur`, `visibilitychange`, `setBindings()`, and `stop()`, matching `lookAccumX`, `lookAccumY`, and `wheelAccum`.
- Updated `packages/input/src/input.browser.test.ts`, `packages/input/src/touch.browser.test.ts`, and `packages/input/README.md` to cover immediate level-bit release alongside monotonic counters (keyboard, mouse binding, gamepad, virtual touch action, key repeat / dual-binding dedup, back-to-back spaced-timestamp queued events, rapid double-taps, and retention across `blur`, `releaseAll()`, and `stop()`).

### `@arcward/sim`
- Updated `copyInput()` in `packages/sim/src/core/sim.ts` to copy `jumpPresses`, `flyTogglePresses`, and `surveyPresses` (omitted from `PR #435`).
- Added internal helper `discretePressCount(input, bit, counter)` (`packages/sim/src/core/input.ts`): computes `(cur[counter] - prev[counter]) >>> 0` and falls back to the `buttons` rising edge only when the counter delta is `0`, preserving compatibility with direct `stepWorld` callers/fixtures that populate bitmasks only without double-counting real `@arcward/input` snapshots (which update both fields in one seqlock write).
- Switched discrete edge checks across all three sim consumers:
  - `packages/sim/src/player/system.ts`: `jumpPressed = discretePressCount(input, INPUT_BUTTONS.jump, 'jumpPresses') > 0` (`wm.rise` remains level-triggered on `cur.buttons & INPUT_BUTTONS.jump`).
  - `packages/sim/src/fly/system.ts`: toggles fly/walk on `(discretePressCount(input, INPUT_BUTTONS.flyToggle, 'flyTogglePresses') & 1) === 1` so multiple rapid toggles within one 60 Hz tick respect parity (removed now-unused internal `pressed()` from `packages/sim/src/fly/fly.ts`; `flyStep` ascent/descent remains level-triggered).
  - `packages/sim/src/survey/system.ts`: runs when `discretePressCount(world.input, INPUT_BUTTONS.survey, 'surveyPresses') > 0` (capped at one raycast per tick since `world.view` is fixed across the tick).
- Added unit and system-integration coverage in `packages/sim/src/core/input.test.ts` (9 tests: `copyInput`, wrapping `uint32` deltas, no double-count / steady hold, release-and-repress while held on adjacent ticks, legacy bitmask fallback, sub-tick walk jump with `buttons === 0`, zero fly-mode ascent when `jumpPresses` advances with `buttons === 0`, `flyTogglePresses` odd/even parity, and `surveyPresses` single emit per tick).

## Verification

- `pnpm exec biome check --write ...` — checked 17 files in 35 ms (fixed 1 file formatting).
- `pnpm --filter @arcward/input typecheck` — pass.
- `pnpm --filter @arcward/sim typecheck` — pass.
- `pnpm --filter @arcward/web typecheck` — pass.
- `pnpm --filter @arcward/input exec vitest run --project node` — 3/3 files, 18/18 tests pass (150 ms).
- `pnpm --filter @arcward/sim exec vitest run` — 15/15 active files (1 skipped `water/capture.test.ts`), 100/100 tests pass (3.39 s; incl. new `src/core/input.test.ts` 9/9 in 71 ms).
  - Recorded tick budgets from Vitest output: `sim tick (clock + fly): 0.35 us` (budget 500 us); `player controller tick (hilly ground): 6.07 us` (budget 300 us).
- `node tools/check/src/cli.ts` — pass (`layers, imports, determinism, task files, wgsl`).
- `@arcward/input` Chromium browser tests (`input.browser.test.ts`, `touch.browser.test.ts`) delegated to the Linux CI `check` workflow.

## Notes / Left unfinished

- Deliberately kept `packages/sim/src/player/system.test.ts` and `packages/sim/src/player/capsule.ts` untouched to stay disjoint from open `PR #433`.
- No `packages/core`, lockfile, or root config changes.
