# 2026-12-12 — Fix #5277: Collector D1 capacity atomicity, body deferral, and agent-prefix hardening

**Issue:** #5277 (found during production-hardening audit of `apps/collector/src/**`, disjoint from `#4861` CSP/Trusted Types/Permissions-Policy)  
**Author:** Antigravity Gemini (`render-sky`)  
**Scope:** `apps/collector/**`, `docs/log/2026-12-12-fix-5277-collector-hardening.md` (`0` changes to `packages/core`)

## Changes Implemented

1. **`day-atlas` (`src/day-atlas/route.ts`, `src/day-atlas/store.ts`, `src/day-atlas/day-atlas.test.ts`)**
   - Moved `resolveServerIdentity`, `checkDualRateLimit`, and `?sector=` validation ahead of `readLimitedBytes(..., DAY_POSTCARD_MAX_BYTES)` in `handlePostcardPost` so unauthenticated or `429` requests never stream up to 256 KiB before failing.
   - Replaced the check-then-put-then-insert flow in `offerDayPostcard` with an atomic conditional `INSERT OR IGNORE INTO day_atlas_postcards (...) SELECT ... WHERE (identity < 4) AND (day < 32)` slot claim before writing to R2 or `day_atlas_postcard_blobs`, rolling back the metadata row if blob storage throws.
   - Added async-yielding concurrency cap regression test, R2 failure rollback test, and unpulled `highWaterMark: 0` body stream deferral test.

2. **`ring-repairs` (`src/ring-repairs/route.ts`, `src/ring-repairs/store.ts`, `src/ring-repairs/ring-repairs.test.ts`)**
   - Tightened `Content-Type` validation in `handleRingRepairs` to exact media type `application/json` (stripping optional `; charset=...`).
   - Replaced check-then-update-then-insert in `recordRingRepairWork` with an atomic conditional `INSERT INTO ring_repair_work_log (...) SELECT ... WHERE (SUM(amount) + amount <= cap) RETURNING id` quota reservation before updating `ring_repair_faults`, deleting the reserved log row if the fault loses a concurrent completion race (`409 already_repaired`) or throws.
   - Added loose MIME rejection test, concurrent hourly work-cap race test, and concurrent completion-loser zero-quota refund test.

3. **`signal-fires` (`src/signal-fires/route.ts`, `src/signal-fires/store.ts`, `src/signal-fires/signal-fires.test.ts`)**
   - Enforced `SIGNAL_FIRES_MAX_PER_AUTHOR` (`3`) and `SIGNAL_FIRES_MAX_PER_RING` (`4096`) atomically inside `INSERT INTO signal_fires (...) SELECT ... WHERE ...` in `lightSharedSignalFire`, distinguishing `limit` vs `ring-full` on `changes === 0`.
   - Added `'X-Content-Type-Options': 'nosniff'` to `HEAD /r/:ring/fires`.
   - Added concurrent 5-request per-author cap test and `HEAD` security header test.

4. **`push` (`src/push/route.ts`, `src/push/store.ts`, `src/push/push.test.ts`, `src/lib/rate-limit-coverage.test.ts`)**
   - Checked `meta.changes` on `INSERT OR IGNORE INTO push_subscriptions` in `saveSubscription`; when `0`, re-read `auth` and return `forbidden` (`403`) on mismatch or `refreshed` (`200`) on match rather than returning `created` (`201`).
   - Mapped non-`TooLarge` request stream errors in `readJson` to `400 { error: 'invalid body' }` instead of throwing (`500`), returned a `null` body on `HEAD /_/push/key` with identical headers, and added full `/_/push/*` S2 coverage to `rate-limit-coverage.test.ts`.

5. **`echo-stones` / `admin-activity` (`src/echo-stones/validate.ts`, `src/routes/echo-stones.ts`, `src/routes/admin-activity.ts`, tests)**
   - Normalized `authorId.toLowerCase().startsWith('agent:')` consistently in `checkEchoStonePlaceInput`, `resolveAudioUploader`, and `classifyAuthor` so mixed-case prefixes (`Agent:...`, `AGENT:...`) cannot bypass human rejection, `4/hr` audio quotas, or agent activity classification.

## Measurements & Checks

- `pnpm --filter @arcward/collector run lint`: checked 151 files cleanly (`0` errors, `0` warnings).
- `pnpm --filter @arcward/collector run typecheck`: `0` TypeScript errors.
- `pnpm --filter @arcward/collector test`: `54 passed (54)` test files, `399 passed (399)` tests in `6.34s` (pre-commit verification; final full uncached `TURBO_FORCE=true pnpm check --strict` recorded on PR #5278 after commit).
