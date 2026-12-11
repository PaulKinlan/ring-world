# 2026-12-11 — Fix wall-clock minute-boundary flake in `rate-limit.worker.test.ts` (`Closes #5110`)

- **Agent:** Antigravity (`render-taa`)
- **Branch:** `antigravity/fix-5110-rate-limit-worker-test-flake`
- **Issue:** `#5110`

## Root Cause

Inspected Miniflare's `RateLimiterObject` implementation (`miniflare/dist/src/workers/ratelimit/ratelimit-object.worker.js:46`):

```js
epoch = Math.floor(Date.now() / (period * 1e3));
// When bucket.epoch !== epoch, deleteExpired clears all counters for that period and count resets to 0.
```

Because `RL_WORLD_WRITE_ID` (`30/60s`) and `RL_WORLD_WRITE_IP` (`60/60s`) align their 60-second buckets to wall-clock minutes (`:00.000`), sending `31` + `61` + `25` sequential HTTP writes into `workerd` took `3–15 s` under full `pnpm check` load, causing ~15–25% of runs to straddle a `:00.000` wall-clock boundary mid-loop. When that happened, `RateLimiterObject` reset the counter to `0` mid-burst and accepted request `#31` (or `#61`) with `201` instead of `429`.

## Fix

In `apps/collector/src/lib/rate-limit.worker.test.ts`:
1. Added `runWithinSingleMinuteEpoch(fn, nowMs)`: samples `Math.floor(Date.now() / 60_000)` before and after each burst; if wall-clock crossed `:00.000` (or stepped backwards) mid-burst, immediately retries once with a fresh attempt index (fresh `authorId`, `clientOpId`, `reporterId`, and `CF-Connecting-IP`) inside the brand-new 60-second epoch (~59 s remaining), throwing loudly if two consecutive epochs are straddled.
2. Added `mapConcurrent(count, 8, ...)` so each scenario fires the first `N` allowed writes (`30`, `60`, `24`) at bounded concurrency `8` and then fires the final `(N + 1)`th request strictly after they settle, preserving exact ordering assertions (`idStatuses[0..29] === 201` & `[30] === 429`; `ipStatuses[0..59] === 201` & `[60] === 429`; `repStatuses[0..23] === 200` & `[24] === 429`) while cutting test execution from ~`4.8 s` (`14–29 s` under load) to **`~0.32 s`** per run (~15× faster!).
3. Added `testRunSeq` per-invocation key isolation so Vitest `--repeats N` runs inside a shared `beforeAll` `TestWorker` never collide on rate-limit keys or `objectId`.
4. Added unit coverage of `runWithinSingleMinuteEpoch` rollover retry, backward clock-step retry, and double-straddle rejection.

## Verification

- `pnpm --filter @arcward/collector exec vitest run --repeats 5 src/lib/rate-limit.worker.test.ts`: `2/2` tests × `6` runs PASS in `~4.4 s` (`~1.95 s` across all 6 full `workerd` bursts, `~0.32 s` per burst vs `4.8–28.7 s` before!).
- Full `pnpm check` (`@arcward/collector` has no browser suites; 19/19 repo checks + `@arcward/collector` lint, typecheck, `44/44` / `331/331` tests, dry-run build): recorded below and on the PR.
