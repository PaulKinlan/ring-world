# 2026-12-12 — Fix #5277: Collector D1 capacity atomicity, body deferral, and agent-prefix hardening

**Issue:** #5277 (found during production-hardening audit of `apps/collector/src/**`, disjoint from `#4861` CSP/Trusted Types/Permissions-Policy)  
**Author:** Antigravity Gemini (`render-sky`)  
**Scope:** `apps/collector/**`, `docs/log/2026-12-12-fix-5277-collector-hardening.md` (`0` changes to `packages/core`)

## Findings & Planned Fixes

1. **`day-atlas` (`src/day-atlas/route.ts`, `src/day-atlas/store.ts`)**
   - Move `resolveServerIdentity` and `checkDualRateLimit` (plus `?sector=` validation) ahead of `readLimitedBytes(..., DAY_POSTCARD_MAX_BYTES)` in `handlePostcardPost` so unauthenticated / `429` requests do not stream up to 256 KiB before failing.
   - Replace check-then-put-then-insert in `offerDayPostcard` with an atomic conditional `INSERT OR IGNORE INTO day_atlas_postcards (...) SELECT ... WHERE (identity < 4) AND (day < 32)` claim before writing R2 / `day_atlas_postcard_blobs`, rolling back the metadata row if blob persistence throws.

2. **`ring-repairs` (`src/ring-repairs/route.ts`, `src/ring-repairs/store.ts`)**
   - Enforce strict media type parsing (`split(';')[0]?.trim().toLowerCase() === 'application/json'`) in `handleRingRepairs`.
   - Atomically reserve the rolling 1-hour work cap via conditional `INSERT INTO ring_repair_work_log (...) SELECT ... WHERE (SUM(amount) + amount <= cap) RETURNING id` before updating `ring_repair_faults`, deleting the reserved log row if the concurrent fault already completed (`already_repaired`) or threw.

3. **`signal-fires` (`src/signal-fires/route.ts`, `src/signal-fires/store.ts`)**
   - Enforce `SIGNAL_FIRES_MAX_PER_AUTHOR` (`3`) and `SIGNAL_FIRES_MAX_PER_RING` (`4096`) atomically inside `INSERT INTO signal_fires (...) SELECT ... WHERE ...` in `lightSharedSignalFire`, distinguishing `limit` vs `ring-full` cleanly when zero rows insert.
   - Add `'X-Content-Type-Options': 'nosniff'` to `HEAD /r/:ring/fires` responses.

4. **`push` (`src/push/route.ts`, `src/push/store.ts`, `src/lib/rate-limit-coverage.test.ts`)**
   - Inspect `meta.changes` after `INSERT OR IGNORE INTO push_subscriptions` in `saveSubscription`; when `0`, re-read `auth` and return `forbidden` (`403`) on mismatch or `refreshed` (`200`) on match rather than unconditionally returning `created` (`201`).
   - Return `400 { error: 'invalid body' }` on non-`TooLarge` stream read errors in `readJson`, return a `null` body on `HEAD /_/push/key`, and add `/_/push/*` S2 coverage to `rate-limit-coverage.test.ts`.

5. **`echo-stones` / `admin-activity` (`src/echo-stones/validate.ts`, `src/routes/echo-stones.ts`, `src/routes/admin-activity.ts`)**
   - Normalize `.toLowerCase().startsWith('agent:')` consistently in `checkEchoStonePlaceInput`, `resolveAudioAuthor`, and `classifyAuthor` so mixed-case prefixes such as `Agent:...` cannot bypass human validation or downgrade `4/hr` audio limits.

## Verification Log

- _In progress: adding failing/regression tests and verifying full `TURBO_FORCE=true pnpm check --strict`._
