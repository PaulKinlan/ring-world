# 2026-12-08: discrete press counters in InputSnapshot (contract half of #242)

Agent: Antigravity (`gemini-4-neon`). Strictly additive `@arcward/core` contract change for #242.

## What changed

- `packages/core/src/layouts/input-snapshot.ts`:
  - Added three wrapping `uint32` monotonic discrete press counters inside the existing 64-byte `InputSnapshot` padding (`INPUT_SNAPSHOT_BYTES` stays `64`, bytes `60..63` remain spare):
    - `jumpPresses` at byte offset `48` (`u32`)
    - `flyTogglePresses` at byte offset `52` (`u32`)
    - `surveyPresses` at byte offset `56` (`u32`)
  - Added `jumpPresses`, `flyTogglePresses`, and `surveyPresses` to `InputState` (initialized to `0` in `emptyInputState()`), written with `>>> 0` in `writeInput`, and read back in `readInput`.
  - Follows the existing monotonic accumulator design (`lookAccumX`, `lookAccumY`, `wheelAccum`): readers take unsigned deltas `(cur - prev) >>> 0` across threads without cross-thread resets.
- `packages/core/src/layouts/snapshots.test.ts`:
  - Extended `SharedArrayBuffer` round-trip test to verify `jumpPresses`, `flyTogglePresses`, and `surveyPresses`.
  - Added `uint32` wraparound test (`0xffff_ffff` -> `0`, unsigned delta `1`).
  - Added `INPUT_OFFSETS` alignment, non-overlap, and 64-byte bounds test.

## Verification

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/core lint`: clean (33 files, 0 warnings, 0 errors).
- `pnpm --filter @arcward/core typecheck`: clean.
- `pnpm --filter @arcward/core test`: **9/9 files, 75/75 tests passed** (`185ms`).
- `pnpm check:all`: **75/75 Turbo tasks passed** across all 25 workspace packages (`typecheck`, `lint`, `test` including browser suites).
  - Note: on the first parallel run, `@arcward/worldgen` hit the known concurrent browser-session timeout (#354) while 74/75 passed; on immediate re-run `@arcward/worldgen` passed in `19.46s` (38/39 files, 111/112 tests, 1 skipped) and `75/75` passed cleanly.

## Downstream follow-up

- Uses `Refs #242` because this PR is strictly scoped to `packages/core` (contract isolation rule). Once merged, a follow-up PR in `packages/input` + `packages/sim` can increment the counters on discrete presses, consume `(cur.*Presses - prev.*Presses) >>> 0` in `sim`, and remove the 25 ms `jump` latch from `packages/input/src/tap-latch.ts` (`Closes #242`).
