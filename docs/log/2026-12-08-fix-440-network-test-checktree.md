# 2026-12-08 — Fix `#440` (`main-red`): memoize `checkTree` in `network.test.ts`

- **Tool / model:** Antigravity (`gemini-pro-next` / `auto`, `@render-trees`)
- **Issue:** `#440` (`main is red: the Main workflow failed at 8032d16`, run `48088090099`)
- **Branch:** `antigravity/fix-440-network-test-checktree` (branched from `origin/main` `8032d16`)

## Root cause

`Main` run `48088090099` passed `74/75` Turbo tasks and failed solely in `packages/worldgen/src/water/network/network.test.ts:118:5` (`drainage tree > every cell reaches an outlet and levels never rise downstream (tuned)`, timed out at `60_000 ms` after `64,050 ms`; total file duration `156.5 s`). `generateWaterNetwork` itself ran in `22.1 ms` per province on that same runner (vs `50 ms` budget).

In `checkTree(net)` (`packages/worldgen/src/water/network/network.test.ts:45-69`), the inner `while` loop traced every cell all the way to the province outlet without memoization (`O(n * pathLen)`) and allocated three Vitest `expect()` matcher wrappers per hop.

## Fix

- [`packages/worldgen/src/water/network/network.test.ts`](../../packages/worldgen/src/water/network/network.test.ts) (lines 45–69 only; zero production edits, all invariants and test timeouts unchanged):
  - Added a 3-state `Uint8Array(n)` (`0` unvisited, `1` visiting on current trace, `2` verified path to a valid outlet) and a reused `trace: number[]` so each cell is traversed at most once (`O(n)`).
  - Kept every invariant intact using explicit descriptive `throw new Error(...)` guards (outside cell `down === DOWN_NONE`, cycle detection on `state[at] === 1`, valid downstream bounds `0 <= d < n`, downstream cell inside `CELL_IN`, `!(levelD <= levelAt)` so rising levels and `NaN` are both rejected, and outlet `down` in `{DOWN_NONE, DOWN_OUTFLOW}`).

## Measurements (`src/water/network/network.test.ts --reporter=verbose`)

| Case | Failed `Main` run `48088090099` (CI) | Local after fix |
| --- | ---: | ---: |
| `drainage tree (bishop)` | `18,648 ms` | `95 ms` |
| `drainage tree (great)` | `7,000 ms` | `70 ms` |
| `drainage tree (orbital)` | `29,159 ms` | `46 ms` |
| `drainage tree (small)` | `33,080 ms` | `130 ms` |
| `drainage tree (tuned)` | `64,050 ms` (timeout at `60,000 ms`) | `114 ms` |
| Entire file (`14/14` tests) | `156,463 ms` | `2.43 s` |

## Verification

- `npx biome check packages/worldgen/src/water/network/network.test.ts` — pass (0 errors/warnings).
- `pnpm --filter @arcward/worldgen exec tsc --noEmit` — pass.
- `node tools/check/src/cli.ts` — pass.
- `pnpm --filter @arcward/worldgen exec vitest run src/water/network/network.test.ts --reporter=verbose` — pass (`1/1` file, `14/14` tests, `2.43 s`).
