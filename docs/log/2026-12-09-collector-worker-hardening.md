# Session log: 2026-12-09 collector worker hardening

**Agent:** `[antigravity gemini-flash-next]` (swarm worker `light`)  
**Branch:** `antigravity/fix-collector-security-guards` (branched from `origin/main` at `9294452e`)  
**Environment:** Mac (OFF-GPU; 0 GPU locks held)

## Summary

Performed a security, input-validation, and edge-case hardening sweep across `apps/collector/src/` with regression tests, zero changes to `wrangler.*`, `packages/core`, `.github/workflows/**`, or `pnpm-lock.yaml`.

## Changes made

- **Stream reading & HTTP method helpers (`apps/collector/src/lib/body.ts`):**
  - Guarded `readLimited` against non-finite or negative `limit` values, ignored empty stream chunks safely, caught stream `.cancel()` errors, and ensured `reader.releaseLock()` always runs in a `finally` block.
  - Added shared `methodNotAllowed(allow)` JSON `405` helper with `Allow` and `Cache-Control: no-store`.
- **Rate limiter safety (`apps/collector/src/lib/rate-limit.ts`):**
  - Validated finite bounds (`capacity > 0`, `refillPerSecond >= 0`, `maxKeys >= 1`) in `RateLimiter` and avoided `capacity / 0` (`NaN`/`Infinity`) issues in `#evict` when `refillPerSecond === 0`.
- **Privacy scrubbing & fanout bounds (`apps/collector/src/lib/privacy.ts`):**
  - Added `hasControlChars` and `stripControlChars` helpers without regex control literals.
  - Restricted `scrubPageUrl` to `http:` / `https:` URLs (rejecting `javascript:`, `data:`, `blob:`, and `file:` schemes).
  - Removed shared module-level `/g` regex mutable state across async `scrubFreeText` and `scrubEmailsInEncoded` calls.
  - Stripped control characters in `scrubAddress` and capped `scrubJsonValue` fanout (`<= 256` array elements, `<= 256` object keys, `<= 128` char keys).
- **Schema & string validation (`apps/collector/src/lib/validate.ts`):**
  - Rejected NUL (`\0`) in batch context and name/URL fields, rejected control characters and whitespace-only report `type` strings, and added upper length guards on `error` record strings (`msg <= 16_384`, `stack <= 32_768`, `src <= 4096`).
- **Cloudflare Access JWT verifier (`apps/collector/src/lib/access.ts`):**
  - Bounded incoming JWT length (`<= 8192` bytes) and `jwks` key imports (`<= 64`), rejected `crit` header extensions and non-RS256/non-verify RSA JWKs, required finite `exp`/`nbf`/`now` checks (rejecting string/invalid `nbf`), and guarded key cache TTLs against backward clock skew.
- **Workers Analytics Engine SQL builder (`apps/collector/src/lib/analytics-sql.ts`):**
  - Enforced `MAX_SQL_STRING_LEN = 1024` in `escapeSqlString` and clamped `executeAnalyticsSql` `timeoutMs` to `[1, 60_000]` ms so oversized values cannot overflow 32-bit timer delays.
- **Sourcemap stack resolution (`apps/collector/src/sourcemaps/resolve.ts`):**
  - Clamped `maxFrames` to finite `[0, 200]` and stopped parsing/allocating per-line frames once `seenFrames >= maxFrames`.
- **Router, health, admin, and ingest routes (`apps/collector/src/router.ts`, `routes/health.ts`, `routes/admin.ts`, `routes/admin-api.ts`, `routes/admin-page.ts`, `routes/reports.ts`, `routes/obs.ts`):**
  - Enforced `GET`/`HEAD` (`405`) via `methodNotAllowed()` on `/_/health`, dev-only `/_/dev/recent`, `/admin` UI, and reused it across static asset and world link handlers.
  - Added multi-pass `hasPathTraversal` guards (`..`, `.`, `\`, `\0`) returning `404` JSON on `/assets/surfaces/` and `/assets/models/` plus safe `.cancel().catch(() => {})` cleanup.
  - Redacted D1 internal error details from public `/_/health?db=1` responses outside `ENV=dev` (`db: 'unavailable'`).
  - Hardened `admin-api.ts` query parsing against non-finite clocks, NUL bytes, and oversized filters (`> 256`, cursor `> 320`), clamped `Math.max(0, ...)` default windows, guarded `slow` / `sessions` aggregations against non-finite JSON/row numbers, and added `rel="noopener"` on external endpoint links in `admin-page.ts`.
  - Sanitized and capped `CF-Connecting-IP` rate-limit keys in `reports.ts`.

## Tests & Verification

Added regression tests in:
- `apps/collector/src/lib/lib.test.ts`
- `apps/collector/src/admin-access.test.ts`
- `apps/collector/src/lib/analytics-sql.test.ts`
- `apps/collector/src/routes/dev-recent.test.ts`
- `apps/collector/src/routes/reports.test.ts`
- `apps/collector/src/sourcemaps/sourcemaps.test.ts`
- `apps/collector/src/admin-worker.test.ts`
- `apps/collector/src/worker.test.ts`
- `apps/collector/src/worker-prod.test.ts`

Commands run and observed after edits:
- `pnpm exec biome check --write apps/collector/src`: passed (`45` files checked, `0` fixes needed on final check).
- `pnpm --filter @arcward/collector exec tsc --noEmit`: passed.
- `pnpm --filter @arcward/collector exec vitest run`: `14/14` test files, `155/155` tests passed (`2.97s`).
- `pnpm exec turbo run typecheck lint --affected`: `Tasks: 22 successful, 22 total`.
- `pnpm --filter @arcward/web run build`: built in `666ms`.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`.
