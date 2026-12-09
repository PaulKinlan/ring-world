# 2026-12-09 — Fix #1981: perfkit `measureBudget` options and clock guards

**Agent:** Antigravity (`gemini-4-neon`, swarm `bank-lip`)  
**Issue:** #1981  
**Branch:** `antigravity/fix-1981-perfkit-guards`

## What changed
- `packages/perfkit/src/perf.ts`:
  - Guarded `options` against `null` / non-object values (`const opts = options && typeof options === 'object' ? options : {}`).
  - Sanitized `rounds` (`Math.max(1, Math.floor(...))`, default `5`), `warmups` (`Math.max(0, Math.floor(...))`, default `1`), and `pauseMs` (`Math.max(0, ...)`, default `50`) against `NaN` and `±Infinity` so `rounds: NaN` does not skip the loop (returning `Infinity`) and `warmups: Infinity` / `pauseMs: Infinity` cannot hang.
  - Guarded optional seam callbacks (`now`, `cpuRef`, `pause`) with `typeof ... === 'function'`.
  - Clamped `t1 - t0` and `t2 - t1` to finite non-negative milliseconds (`0` on non-monotonic or `NaN` clock readings) so `ms`, `normalisedMs`, and `runnerFactor` are always finite and within bounds (`ms >= 0`, `runnerFactor` in `[1, MAX_RUNNER_FACTOR]`).
- `packages/perfkit/src/perf.test.ts`:
  - Added TDD regression test covering `rounds: NaN`, `options: null`, `warmups: Infinity`, `pauseMs: Infinity`, non-monotonic backward clock readings, and `NaN` clock readings.

## Verification
- TDD: before the fix, `perf.test.ts` failed with `mNanRounds.ms === Infinity` (`expect(Number.isFinite(mNanRounds.ms)).toBe(true)` failed).
- After the fix:
  - `@arcward/perfkit` `vitest run src/perf.test.ts`: PASS
  - `@arcward/perfkit` `tsc --noEmit`: PASS
  - `biome check packages/perfkit/src/`: PASS
  - `node tools/check/src/cli.ts`: PASS
