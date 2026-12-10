# 2026-12-10 — Fix `#3038` (`tools/logs` activity canonical `/w/` URL, strict ring key validation, and SQLite error propagation)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Issue:** Closes `#3038`
- **Branch:** `antigravity/fix-3038-logs-activity`

## Changes
1. **`tools/logs/src/activity.ts`:**
   - Updated `buildVisitUrl` to emit canonical `/w/${encodeURIComponent(k)}?flags=shared-edits` instead of non-canonical `/?r=...`.
   - Tightened `VALID_RING_KEY_RE` to `/^[a-z0-9][a-z0-9._-]{0,63}$/i` and exported `isValidActivityRingKey(raw)` rejecting `..` path traversal and `:` characters.
   - Narrowed `safeAll` catch handler via `isMissingTableError(err)` so only `no such table` SQLite errors return `[]`, while real SQLite errors propagate.
2. **`tools/logs/src/args.ts`:**
   - Switched `--ring` validation to shared `isValidActivityRingKey` so CLI validation matches `activity.ts`.
3. **`tools/logs/src/activity.test.ts`:**
   - Updated fixtures and pinned canonical `/w/<ringKey>?flags=shared-edits` `visitUrl` output on local SQLite `activeWorlds` and `entries`.
   - Added tests verifying `..` and `:` ring keys are rejected by both `--ring` and `isValidActivityRingKey`.
   - Added test verifying non-`no such table` SQLite errors (e.g. malformed `world_ops` missing columns) propagate from `queryLocalActivity`.

## Verification
- `biome check tools/logs/src/`
- `pnpm --filter @arcward/tool-logs typecheck`
- `pnpm --filter @arcward/tool-logs test`
