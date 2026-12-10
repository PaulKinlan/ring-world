# 2026-12-10 — Harden Collector Lib & Remaining Admin/Dev/Reports/World Routes (#123)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-collector-lib-routes-hardening`

## Summary

Hardened the remaining disjoint `apps/collector/src/{lib,routes}/**` modules (100% file-disjoint from `#4423` & `#4456`; zero edits to `wrangler.jsonc` or `env.ts`):

1. **`apps/collector/src/lib/analytics-sql.ts`:** added `MAX_AE_RESPONSE_BYTES` (`8 MiB`) bounded response reader (`readResponseBounded`) with `Content-Length` pre-check and stream cancellation on overflow/abort (eliminating unbounded `res.text()` memory risk); rejected arrays in `config`/`filter` checks via `isRecordRow`; replaced raw property reads on ClickHouse responses & rows with `Object.hasOwn` (`own`).
2. **`apps/collector/src/lib/fingerprint.ts`:** replaced polynomial-backtracking regex `/^at (?:(.*?) \()?(.*?):\d+:\d+\)?$/` in `parseFrame` with O(n) linear `lastIndexOf(':')` scanning while preserving exact V8 and SpiderMonkey/JSC output.
3. **`apps/collector/src/lib/body.ts`:** guarded optional `request.headers?.get(...)` and cancelled the stream reader in `finally` if `reader.read()` throws partway through `readLimited`.
4. **`apps/collector/src/routes/admin.ts`:** wrapped `new URL(request.url)` in `try/catch` returning `400` JSON with `X-Robots-Tag: noindex`, and trimmed `ACCESS_TEAM_DOMAIN`/`ACCESS_AUD`/`Cf-Access-Jwt-Assertion` in `adminIdentity`.
5. **`apps/collector/src/routes/dev-recent.ts`:** added `X-Content-Type-Options: nosniff` and `X-Robots-Tag: noindex` headers to `/_/dev/recent`, and used `Object.hasOwn` in `stackCell`.
6. **`apps/collector/src/routes/reports.ts`:** converted non-`TooLarge` body stream read errors to `400` JSON (instead of unhandled `500`), trimmed `r.type`, and fell back to `headerUa` when `r.user_agent` is blank.
7. **`apps/collector/src/routes/world-validate.ts`:** replaced remaining raw property reads in `validateGhostSample` and `validatePayload` with `Object.hasOwn` (`own`) and normalized `-0 -> 0` in `validateVec3`, `validateGhostSample`, `radiusM`, and `durationMs`.

## Verification

- `./node_modules/.bin/biome check` (`10` touched files): **0 issues**
- `./node_modules/.bin/tsc -p apps/collector/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root apps/collector` (`src/lib/` + `src/routes/{admin-activity,admin-page,dev-recent,reports,world,shared-directory,shared-edits,obs}.test.ts`): **11/11 files, 97/97 tests PASS (including live `workerd` + D1 E2E!)**
