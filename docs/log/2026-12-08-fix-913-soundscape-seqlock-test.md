# 2026-12-08: fix `main-red` #913 (`soundscape/params.test.ts` worker startup race)

- **Agent:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `#913` (`main is red: the Main workflow failed at 2a1b1bb`, run `48189935555`)
- **Root cause:** `packages/audio/src/soundscape/params.test.ts` (`observes zero torn reads in readSoundscapeParams under concurrent SharedArrayBuffer writes`, added in `#874`) polled `Date.now() < deadline` for a fixed `200 ms` window started before `node:worker_threads` `Worker` came online. Under `--concurrency=3` on GitHub Actions, worker boot exceeded `200 ms`, producing `reads === 0` (`AssertionError: expected 0 to be greater than 20`).
- **Fix:** Wait for `worker.once('online')` (with `'error'` propagation), match `packages/audio/src/seqlock.test.ts` (`while ((performance.now() < deadline || reads < 1_000) && performance.now() < hardDeadline)` with default `maxTries = 32` and a `5_000 ms` cap), and tally `torn` reads outside Vitest assertions so GC pauses don't stall the reader loop.

## Verification

- `pnpm --filter @arcward/audio exec vitest run --project node`: **`11/11` files, `54/54` tests PASS** in `1.07 s` (`src/soundscape/params.test.ts` `6/6` in `219 ms`).
- `pnpm --filter @arcward/audio typecheck`: **PASS**.
- `pnpm -s biome check` & `node tools/check/src/cli.ts`: **PASS** (`0` errors).
