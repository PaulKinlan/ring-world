# 2026-12-08 — fix-901-collector-hardening

- **Agent:** Antigravity (`gemini-4-neon`, swarm worker `bank-lip`)
- **Issue:** #901 (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-901-collector-hardening`

## What changed

Following a security, SQL/injection, NaN/bounds, and error-handling audit of `apps/collector/src/**` (strictly disjoint from draft PR #881), fixed five input-validation, Analytics Engine timestamp-bound, prototype-safety, and JWKS auth resilience bugs:

1. **Report `user_agent` / `age` / `url` validation (`apps/collector/src/lib/validate.ts`, `apps/collector/src/lib/privacy.ts`)**
   - `checkReports` now validates `r.user_agent` (`string`, `<= 1024`), `r.age` (`finite >= 0`), and `r.url` (`string`, `<= 4096`), returning HTTP 400 instead of passing non-string payloads like `{"toString":1,"valueOf":1}` into `userAgentClass` (which previously threw an uncaught `TypeError` / HTTP 500) or letting non-strings override the HTTP `User-Agent` header.
   - Added a `typeof ua !== 'string'` defense-in-depth guard in `userAgentClass`.
2. **Non-negative `span.d` and `hist` bounds (`apps/collector/src/lib/validate.ts`)**
   - `checkRecord` now rejects negative `span.d`, negative or fractional `hist.count`, and negative `hist.{p50,p95,p99,max}` so untrusted batches cannot poison weighted `p50` aggregates in `/admin/api/frames` (D1 and Analytics Engine) or skew `/admin/api/slow` overlap windows. Signed `count.v` gauges/deltas remain allowed.
3. **Negative & ClickHouse `UInt32` timestamp bounds (`apps/collector/src/routes/admin-api.ts`, `apps/collector/src/lib/analytics-sql.ts`)**
   - Clamped relative `parseTime` durations (`now - delta`, e.g. `since=99999d`) at `0` and rejected pre-epoch ISO dates (`< 0`, e.g. `since=1960-01-01`) with HTTP 400 so production Analytics Engine queries no longer fail `assertFiniteNonNegative` and silently fall back to D1.
   - Guarded `buildWhere` against ClickHouse's `UInt32` `DateTime` maximum (`MAX_AE_DATETIME_S = 0xffff_ffff`, `2106-02-07T06:28:15Z`): `since` above the max emits `1 = 0`, and `beforeT` above the max omits the redundant upper bound instead of emitting an out-of-range `toDateTime(...)`.
   - Forwarded `beforeT` on the Analytics Engine `/admin/api/frames` path to match D1 behavior.
4. **Prototype-safe JSON scrubbing (`apps/collector/src/lib/privacy.ts`)**
   - Changed `scrubJsonValue` to construct plain object outputs with `Object.create(null)` so untrusted JSON containing `"__proto__"` keys cannot invoke `Object.prototype.__proto__` and mutate the scrubbed object's prototype.
5. **Resilient Access JWKS parsing & fetch handling (`apps/collector/src/lib/access.ts`)**
   - Skipped non-signing (`use !== 'sig'`) keys and isolated per-key `crypto.subtle.importKey` errors in `importKeys` so one malformed or encryption JWK in the JWKS response cannot break all valid signing keys.
   - Wrapped default JWKS network failures, malformed JSON responses, and missing `keys` arrays in `AccessDenied` so `adminIdentity` returns 404 cleanly instead of surfacing an unhandled 500.

## Verification

- `pnpm --filter @arcward/collector typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/collector lint`: PASS (`45` files, `0` issues)
- `pnpm --filter @arcward/collector test`: PASS (**11/11** files, **131/131** tests — `86/86` unit + `45/45` Miniflare/Wrangler integration)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
