# Collector Rate-Limit LRU Eviction, IP Fallback Quota & Stream/Header Hygiene (`#4763`)

- **Date:** 2026-12-10
- **Tool / Model:** Antigravity (`gemini-flash-next`, swarm role `player-controller`)
- **Issue:** Closes `#4763` (`fix(collector): replace rate-limit .clear() reset with LRU eviction, add IP fallback quota & harden stream/header errors`)
- **Branch:** `antigravity/fix-4763-collector-rate-limit-hygiene`

## Summary of Changes

1. **LRU eviction replacing `.clear()` resets (`apps/collector/src/lib/rate-limit.ts`, `apps/collector/src/shared-edits/store.ts`, `apps/collector/src/echo-stones/store.ts`):**
   - Replaced `#buckets.clear()` in `RateLimiter.#evict` with `evictOldestLru`, promoting active keys to MRU on access so hitting `maxKeys` evicts only the oldest inactive entries rather than resetting rate limits globally.
   - Extracted shared `HourlyQuotaLimiter` in `apps/collector/src/lib/rate-limit.ts` (extended by both `HourlyEditRateLimiter` and `HourlyEchoRateLimiter`) using the same MRU promotion and oldest-key LRU eviction, removing duplicated sliding-window code across stores.

2. **IP fallback & secondary IP buckets (`apps/collector/src/lib/rate-limit.ts`, `apps/collector/src/routes/world.ts`, `apps/collector/src/routes/shared-edits.ts`, `apps/collector/src/routes/echo-stones.ts`):**
   - Added `extractClientIp` (strictly reading `CF-Connecting-IP`, ignoring caller-controlled `X-Forwarded-For`) and `clientIpRateKey`.
   - Updated `resolveAudioUploaderKey` in `apps/collector/src/routes/echo-stones.ts` to prefer `CF-Connecting-IP` over `X-Arcward-Author-Id`, stopping rotated-header quota bypasses on `PUT /echo-stones/audio`.
   - Added secondary per-IP buckets on `POST /_/w/:ringKey/ops` (`RateLimiter(60, 2)`), `POST /_/w/:ringKey/edits` (`HourlyEditRateLimiter(1024, 1024)`), and `POST /_/w/:ringKey/echo-stones` (`HourlyEchoRateLimiter(48, 48)`), checked after idempotency deduplication so retries do not consume quota and saturated IPs return `429` before allocating per-author entries.

3. **Stream/body & URL/header error hygiene (`apps/collector/src/lib/body.ts`, routes, and DO handler):**
   - Shared `readLimitedBytes` and `parseRequestUrl` helpers in `apps/collector/src/lib/body.ts` (removing duplicate `readLimitedBytes` in `apps/collector/src/routes/echo-stones.ts`).
   - Mapped non-`TooLarge` request stream read failures to `400` instead of `500` in `obs.ts`, `world.ts`, `shared-edits.ts`, `echo-stones.ts`, and `presence-do/region-shard-do.ts`.
   - Added `X-Robots-Tag: noindex` to the unauthenticated `404` response in `apps/collector/src/routes/admin.ts`.
   - Added `Content-Type: application/json` (`415`) validation to `handleAdminSharedEditsRollback` in `apps/collector/src/routes/shared-edits.ts`.
   - Guarded `new URL(request.url)` with `parseRequestUrl` in `world.ts`, `shared-edits.ts`, `echo-stones.ts`, `admin.ts`, `obs.ts`, `health.ts`, `shared-directory.ts`, `admin-activity.ts`, and `admin-api.ts`.

## Verification

- `biome check --write` on all 20 touched source and test files: clean (`17ms`).
- `pnpm --filter @arcward/collector typecheck`: passed.
- `pnpm --filter @arcward/collector test:node`: `37/37` test files, `288/288` tests passed in `5.01 s` (including live `workerd` E2E tests and `admin-worker.test.ts` unauthenticated `/admin` `404` `X-Robots-Tag: noindex` checks).
- Repo-wide `pnpm check` on the pushed commit SHA: recorded on the PR comment.
