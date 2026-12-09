# 2026-12-09: Harden `@arcward/collector` route guards (`admin-api`, `admin`, `dev-recent`, `obs`, `reports`)

Tool / model: `[antigravity gemini-4-neon]`

## Summary

Hardened the collector Worker route handlers in `apps/collector/src/routes/` (100% disjoint from `sourcemaps/**`, `lib/**`, and `og/**`):

1. **`admin-api.ts`**:
   - Fixed the `#521`-equivalent SQLite `loaf` query bug in `slow()` (`typeof(json_extract(data_json, '$.ms')) IN ('integer', 'real') AND json_extract(data_json, '$.ms') < 9e999`) so string or `Infinity` `ms` values can no longer steal `LIMIT` slots or emit corrupt durations.
   - Enforced `Number.isFinite()` checks on `d.ms` and `d.start` in `slow()`.
   - Guarded non-string `text`, non-finite `now`, and prototype-safe `Object.hasOwn(UNITS, ...)` in `parseTime()`, plus nullish `params` in `parseQuery()`.
   - Fixed `sessions()` equal-session comparator returning `1` instead of `0`, and guarded `q.offset + limit` safe-integer overflow in `sessionDetail()`.
2. **`obs.ts`**:
   - Isolated throwing `resolveStack()` inside `planBatch()` so source-map lookup failures never drop an error telemetry batch.
   - Guarded `boundedJson()` when `JSON.stringify` throws or returns `undefined`.
   - Allowlisted `row.table` (`ALLOWED_TABLES`) and column names (`IDENTIFIER_RE`) in `insertStatement()`, and rejected empty column maps.
   - Isolated `env.OBS_AE?.writeDataPoint()` in `handleObs()` and guarded non-string `gpu`, `address`, and `name` in `gpuClass()`, `ringClass()`, and `analyticsIndex()`.
3. **`admin.ts`, `reports.ts`, `dev-recent.ts`**:
   - Guarded non-string `pathname` in `isAdminPath()` and nullish `request`/`env` in `adminIdentity()`.
   - Guarded `scrubBody()` in `reports.ts` when `JSON.stringify` throws or returns `undefined`.
   - Guarded nullish `results`/`rows`, non-string `esc()`, and prototype-safe `Object.hasOwn(r, c)` in `dev-recent.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/collector typecheck`: PASS
- `pnpm exec biome check apps/collector/src/routes/`: PASS (`10` files, `0` issues)
- `pnpm --filter @arcward/collector exec vitest run src/routes/obs.test.ts src/routes/reports.test.ts src/routes/dev-recent.test.ts`: **3/3 files, 14/14 tests PASS** (`207 ms`)
