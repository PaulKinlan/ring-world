# 2026-12-10 — Fix `#3023` item #1 (`admin-activity` & `admin-page` strict ring-key validation)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Issue:** Refs `#3023` (completes item #1 `#2970` in `apps/collector/src/routes/{admin-activity,admin-page}.ts` — canonical `/w/` URLs and forced-colors `.filter-group button[aria-pressed="true"]` are already live on `main`; this tightens `VALID_RING_KEY_RE` to reject `..` and `:`, matching `tools/logs` PR `#3293`)
- **Branch:** `antigravity/fix-3023-admin-activity-ring-key`

## Changes
1. **`apps/collector/src/routes/admin-activity.ts`:**
   - Tightened `VALID_RING_KEY_RE` to `/^[a-z0-9][a-z0-9._-]{0,63}$/i` and exported `isValidAdminRingKey(raw)` rejecting `..` path traversal and `:` characters in `buildActivityVisitUrl` and `parseRingKey`.
2. **`apps/collector/src/routes/admin-page.ts`:**
   - Reused shared `isValidAdminRingKey` in `buildVisitWorldUrl` and `buildLogsActivityCommand`.
   - Tightened all 4 inline client-script ring-key regex checks (`ringLink`, `visitLink`, `formatCliCmd`, `activityVisitLink`) to disallow `:` and `..`.
3. **`apps/collector/src/routes/admin-activity.test.ts` & `admin-page.test.ts`:**
   - Pinned rejection of `ring..escape` and `ring:colon` across `isValidAdminRingKey`, `buildActivityVisitUrl`, `handleAdminActivity` (`400`), `buildVisitWorldUrl`, and `buildLogsActivityCommand`.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS
- `biome check apps/collector/src/routes/admin-activity.ts apps/collector/src/routes/admin-page.ts apps/collector/src/routes/admin-activity.test.ts apps/collector/src/routes/admin-page.test.ts`: PASS
- `pnpm --filter @arcward/collector typecheck`: PASS
- `pnpm --filter @arcward/collector exec vitest run src/routes/admin-activity.test.ts src/routes/admin-page.test.ts`: PASS
