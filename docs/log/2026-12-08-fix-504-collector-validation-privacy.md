# 2026-12-08 — bug(collector): address length limit, event data scrubbing, pathname email redaction, and admin sessions API (#504)

- **Tool / model:** `[antigravity gemini-4-neon]`
- **Issue:** #504 (`found`, `bug`, `size-S`) — filed during proactive audit of `apps/collector/**`, `packages/obs/**`, and `packages/address/**` (also filed unassigned follow-ups #505 for `packages/obs` and #506 for `packages/address`).
- **Branch:** `antigravity/fix-504-collector-validation-privacy`

## What changed

1. **`apps/collector/src/lib/validate.ts`**
   - Allowed `ctx.address` up to `MAX_ADDRESS_LEN = 2048` (imported from `privacy.ts`) while keeping `MAX_CTX = 256` for `build`, `gen`, `gpu`, and `session`. Prevents valid long canonical world links (e.g. Unicode names or multi-flag `?flags=...` URLs) from failing entire batches with HTTP `400 ctx.address invalid`.
2. **`apps/collector/src/lib/privacy.ts`**
   - Exported `MAX_ADDRESS_LEN = 2048`.
   - Replaced `decodeURIComponentSafe` replacement in `scrubPathname` / `filterWorldQuery` with byte-span `scrubEmailsInEncoded`, redacting literal and percent-encoded emails in place without unescaping unrelated percent-encoded bytes (such as `%2F`, `%20`, or UTF-8 sequences).
   - Extracted shared `scrubJsonValue(value, key, depth, maxString)` for recursive string-leaf scrubbing of structured JSON payloads.
3. **`apps/collector/src/routes/obs.ts` & `apps/collector/src/routes/reports.ts`**
   - Scrubbed `event` record `d` (`data_json`) with `scrubJsonValue(r.d, '', 0, MAX_DATA)` before `boundedJson(..., MAX_DATA)` in `planBatch()`, closing the privacy gap where emails and secret query strings inside `obs.event` payloads were persisted unscrubbed in D1.
   - Reused `scrubJsonValue` in `reports.ts` instead of duplicating recursive traversal.
4. **`apps/collector/src/routes/admin-api.ts`**
   - Guarded `decodeURIComponent` on `/admin/api/sessions/<id>` to return HTTP `400` (`invalid session id encoding`) instead of an uncaught `URIError` HTTP `500`.
   - Honoured `?limit=` up to `SESSION_DETAIL_LIMIT = 2000` in `sessionDetail()` (matching `API_INDEX`) instead of clamping at `MAX_LIMIT = 1000`.
5. **Regression tests**
   - `apps/collector/src/lib/lib.test.ts`: verified 257–2048-char world addresses pass `checkBatch`, >2048-char addresses fail, and `scrubAddress` redacts `%40` emails while keeping `%2F` and `%20` encoded.
   - `apps/collector/src/routes/obs.test.ts`: verified `planBatch` scrubs emails, secret query params, and fragments inside nested `event` `data_json` while preserving canonical world params.
   - `apps/collector/src/admin-worker.test.ts`: verified `/admin/api/sessions/%E0%A4%A` returns `400` and `/admin/api/sessions/sess-a?limit=1500` / `?limit=5000` return `1500` / `2000`.

## Checks run

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/collector typecheck`: passed.
- `pnpm --filter @arcward/collector lint`: passed (43 files, 0 issues).
- `TURBO_SCM_BASE=origin/main pnpm check`: 3/3 Turbo tasks passed in 3.31 s (`@arcward/collector` 10/10 files, 99/99 tests including local Worker/D1 suites).
