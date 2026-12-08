# 2026-12-08 — Production Workers Analytics Engine SQL API in `/admin/api` (`Closes #183`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh` / `@render-trees`)
- **Branch:** `antigravity/feat-183-collector-analytics-engine`
- **Issue:** `#183` (`docs/tasks/collector-analytics-engine.md`)

## Summary

- Added `apps/collector/src/lib/analytics-sql.ts` (with TDD tests in `apps/collector/src/lib/analytics-sql.test.ts`) implementing validated Analytics Engine SQL builders (`buildFramesSql`, `buildPerfSql`, `buildCountsSql`), strict SQL literal & `LIKE` prefix escaping, NUL-byte rejection, dataset identifier validation, bounded `AbortController` timeouts (`8000 ms`), and `FORMAT JSON` numeric string coercion (`_sample_interval`-weighted `p50` via documented `if(...)` denominator guard instead of unsupported `greatest()`).
- Extended `Env` (`CF_ACCOUNT_ID`, `AE_API_TOKEN`, `AE_DATASET`) and added non-secret `"AE_DATASET": "arcward_obs"` default to production `vars` in `apps/collector/wrangler.jsonc`.
- Wired `/admin/api/perf`, `/admin/api/counts`, and `/admin/api/frames` in `apps/collector/src/routes/admin-api.ts` through a shared fallback helper (`queryWithAnalyticsFallback`) that queries Workers Analytics Engine on `db=prod` when `ENV=prod` and credentials exist (`source: 'analytics-engine'`), while keeping `db=preview`, `?session=...`, unconfigured envs, and failed/timed-out AE queries cleanly on D1 (`source: 'd1'`, logged via `console.error`). Updated `/admin/api/summary` (`analyticsEngine`), `API_INDEX`, `apps/collector/src/routes/admin-page.ts`, `apps/collector/AGENTS.md`, and `docs/ops/admin.md`.
- Added Worker/API integration tests in `apps/collector/src/admin-worker.test.ts` covering live AE SQL routing, missing-secret D1 fallback, `db=preview` isolation, `?session=` D1 fallback, `502` error fallback, and `adminPage` HTML status notes.

## Post-deploy note for Paul

Create a read-only Cloudflare API token with **Account -> Account Analytics: Read** permission and set the Worker secrets:

```bash
pnpm --filter @arcward/collector exec wrangler secret put CF_ACCOUNT_ID
pnpm --filter @arcward/collector exec wrangler secret put AE_API_TOKEN
```

## Checks

- `pnpm --filter @arcward/collector test`: PASS (`11/11` files, `120/120` tests in `2.58s`)
- `pnpm --filter @arcward/tool-logs test`: PASS (`7/7` files, `57/57` tests in `192ms`)
- `TURBO_SCM_BASE=origin/main pnpm check`: PASS (`3/3` tasks: `@arcward/collector:typecheck`, `@arcward/collector:lint`, `@arcward/collector:test` in `3.176s`; `node tools/check/src/cli.ts` PASS)
- `pnpm lint`: PASS (`1275` files checked, `0` errors)
