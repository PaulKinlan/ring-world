# Worker Telemetry Ingest, Reporting API, World Ops & Admin Route Hardening

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`contracts`)
- **Branch:** `antigravity/feat-collector-ingest-admin-hardening`
- **Scope:** `apps/collector/src/lib/{body.ts,validate.ts,validate.test.ts}` and `apps/collector/src/routes/{obs.ts,obs.test.ts,reports.ts,reports.test.ts,admin.ts,world-validate.ts,world.ts,world.test.ts}`

## Summary

Audited and hardened the Cloudflare Worker ingestion, reporting, shared-world ops, and admin routes (strictly disjoint from `presence-do/`, `shared-edits/`, `mcp/`, `routes/shared-directory.ts`, and `routes/health.ts`):

1. **Universal `X-Content-Type-Options: nosniff` + `Cache-Control: no-store` (`lib/body.ts`, `routes/admin.ts`, `routes/reports.ts`):**
   - Added `X-Content-Type-Options: nosniff` directly to `json()`, `methodNotAllowed()`, and `noContent()` so every JSON, 405, and 204 response carries both `no-store` and `nosniff`.
   - Upgraded `OPTIONS /_/reports` to return `noContent()` (with `no-store` + `nosniff`).
   - Added empty-body `HEAD /admin` & `HEAD /admin/` support and guaranteed `X-Content-Type-Options: nosniff` alongside `X-Robots-Tag: noindex` & `Cache-Control: no-store` on all authenticated admin responses.
2. **Prototype-Key, Control-Char & UTF-8 Byte Cap Hardening (`lib/validate.ts`, `routes/obs.ts`, `routes/reports.ts`):**
   - Replaced bare property reads in `checkBatch`, `checkRecord`, and `checkReports` with `Object.hasOwn` lookups.
   - Rejected control characters (`\r`, `\n`, ANSI `\x1b`, etc.) in `ctx.{build,gen,gpu,session,address}`, metric/event/span `n`, and `reports[].{url,user_agent}`, plus whitespace-only `ctx.session` and metric/event/span names.
   - Enforced `Content-Type: application/json` (`415`) on `POST /_/obs` (matching `packages/obs` `fetch` + `sendBeacon` JSON blobs).
   - Fixed `boundedJson` (`obs.ts`) and `scrubBody` (`reports.ts`) to cap true **UTF-8 byte length** (`TextEncoder`) instead of UTF-16 `.length` before writing to D1.
   - Blocked prototype-polluting column identifiers (`__proto__`, `constructor`, `prototype`) in `insertStatement`.
3. **World Ops Strict Agent Format, `int32` Bounds & Admin Rollback `415` (`routes/world-validate.ts`, `routes/world.ts`):**
   - Bounded `validatePos` `ts0` to signed int32 (`[-0x80000000, 0x7fffffff]`) with `-0` normalization.
   - Enforced full `agent:<provider>:<slug>` format (`AGENT_ID_RE`) when `authorKind === 'agent'` (closing the bare `'agent:'` bypass) and `Object.hasOwn` reads in `checkWorldOpInput` / `validatePos` / `validatePhrase`.
   - Enforced `Content-Type: application/json` (`415`) on `POST /admin/api/world/rollback`.

## Verification

- `biome check` on all edited collector files: PASS (0 issues)
- `tsc -p apps/collector/tsconfig.json --noEmit`: PASS (0 errors)
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/collector` Vitest (`src/lib/validate.test.ts`, `src/lib/lib.test.ts`, `src/routes/obs.test.ts`, `src/routes/reports.test.ts`, `src/routes/world.test.ts`, `src/admin-access.test.ts`, `src/admin-worker.test.ts`, `src/worker.test.ts`): PASS (incl. live `workerd` + real D1 E2E!)
