# 2026-12-10 — 🏆 Milestone #120: `@arcward/collector` Security, Access JWT, Routing & Health Hardening

- **Agent:** `m2-craft` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-collector-security-routing-health-milestone-120`
- **Scope (`apps/collector/src/**` only — zero edits to `wrangler.jsonc`, `packages/core`, or `pnpm-lock.yaml`):**
  - `apps/collector/src/headers.ts`
  - `apps/collector/src/headers.test.ts`
  - `apps/collector/src/lib/access.ts`
  - `apps/collector/src/admin-access.test.ts`
  - `apps/collector/src/router.ts`
  - `apps/collector/src/routes/health.ts`
  - `apps/collector/src/routes/health.test.ts`
  - `apps/collector/src/routes/obs.ts`
  - `apps/collector/src/og/route.ts`

## What changed

1. **Privacy & security headers (`apps/collector/src/headers.ts`):**
   - Guarded `hasOptedOut(request)` against nullish `request`/`request.headers`.
   - Upgraded `arcward_telemetry` cookie scanning (`hasCookieValue`) to inspect every matching cookie in the header case-insensitively (`=== 'off'`), so a stale path-scoped `arcward_telemetry=on` preceding `arcward_telemetry=off` (or uppercase `OFF`) fails closed.
   - Sanitized `opts.origin` in `securityHeaders` (stripping ASCII control bytes and `"` quotes) before embedding into `Reporting-Endpoints`.

2. **Cloudflare Access JWT verification (`apps/collector/src/lib/access.ts`):**
   - Bounded `defaultFetchKeys` JWKS response reads to `128 KiB` via `readLimited`, failing closed with `AccessDenied('certs: response too large')` instead of unbounded `res.json()`.
   - Enforced `Object.hasOwn` (`ownProp`) and `!Array.isArray` across JWK imports and JWT header/claim extraction (`alg`, `kid`, `crit`, `aud`, `iss`, `exp`, `nbf`, `email`, `common_name`, `sub`).
   - Matched `aud` claims against `config.aud.trim()` (aligning with `config.aud.trim()` validation so trailing whitespace/newlines in Worker secrets never break Access auth).

3. **Worker routing & subrequest cleanup (`apps/collector/src/router.ts`):**
   - Wrapped `new URL(request.url)` in `try/catch` returning `400` JSON instead of throwing unhandled `TypeError`.
   - Extended `hasPathTraversal` to reject ASCII control chars (`0x00..0x1f`, `0x7f`) across decode passes.
   - Cancelled unread upstream `res.body?.cancel().catch(() => {})` on `HEAD /r/*`, `HEAD /w/*`, and `304` branches in `handleModelAsset`/`handleSurfaceAsset` so `workerd` never leaks open asset body streams.

4. **Health, Obs & OG routes (`apps/collector/src/routes/health.ts`, `routes/obs.ts`, `og/route.ts`):**
   - Fixed `resolveBuildMetadata` commit SHA fallback: evaluates `normalizeCommitSha(...)` on each candidate (`BUILD_COMMIT_SHA`, `WORKERS_CI_COMMIT_SHA`, `CF_PAGES_COMMIT_SHA`, `GITHUB_SHA`) individually so an empty/invalid `BUILD_COMMIT_SHA` (`""` or `"unknown"`) falls through cleanly instead of returning `null`.
   - Guarded `readAssetBuildMeta` with `Object.hasOwn`, and added `X-Content-Type-Options: nosniff` on `HEAD /health` and `handleOgCard`.
   - Trimmed `batch.ctx.session.trim()` in `handleObs` rate limiting (preventing whitespace session-key bypass) and rejected array `row.values` in `insertStatement`.

## Verification

- `./node_modules/.bin/biome check` (`9` touched files): **9 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/collector/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root apps/collector` (`headers`, `admin-access`, `routes/obs`, `routes/reports`, `routes/health`, `lib/lib`, `lib/validate`, `og/moderate`, `og/render-png`): **9/9 files, 85/85 PASS**
