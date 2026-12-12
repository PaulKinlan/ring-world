---
id: collector-persist-error-data-json
title: "Persist scrubbed errors.data_json in collector D1 and surface error context/breadcrumbs in /admin, /_/dev/recent, and pnpm logs"
milestone: M4
wave: 36
package: apps/collector
owns:
  - apps/collector/migrations/2026-12-12-error-data.sql
  - apps/collector/src/routes/obs.ts
  - apps/collector/src/routes/obs.test.ts
  - apps/collector/src/routes/admin-api.ts
  - apps/collector/src/routes/admin-page.ts
  - apps/collector/src/routes/admin-page.test.ts
  - apps/collector/src/routes/dev-recent.ts
  - apps/collector/src/routes/dev-recent.test.ts
  - tools/logs/src/queries.ts
  - tools/logs/src/format.ts
  - tools/logs/src/queries.test.ts
  - tools/logs/src/remote.test.ts
depends_on: []
critical_path: false
size: S
design: [08-performance-and-observability.md, 32-telemetry-privacy.md]
---

## Goal

Fix the collector ingestion gap where `apps/collector/src/routes/obs.ts` currently drops `r.d` on `k: 'error'` records by adding an additive nullable `errors.data_json` D1 column, scrubbing and persisting bounded `r.d` metadata on ingest and upsert, and rendering collapsible error context/breadcrumbs across `/admin/api/errors`, `/admin`, `/_/dev/recent`, and `pnpm logs errors` (tracked in `#5509`, decision `docs/decisions/2026-12-12-observability-hardening-no-console-patch.md`). Persisting `errors.data_json` also unblocks end-to-end storage of `r.d.replay` for Wave 35 `#5454` (`infra-deterministic-crash-replay-link`).

> **Hold & coordination note:** Held per Paul's instruction (2026-12-12) pending go-ahead before claiming or dispatching. Note Wave 35 `#5454` (`infra-deterministic-crash-replay-link`) also touches `apps/collector/src/routes/admin-page.ts`; merge latest `origin/main` before editing `admin-page.ts` if `#5454` lands first, and keep `admin-api.ts` (`<= 1138` LOC) and `admin-page.ts` (`<= 1372` LOC) strictly within their frozen `max-loc` caps.

## Consumes

- `apps/collector/migrations/2026-12-08-resolved-stack.sql` (exact precedent for additive nullable `ALTER TABLE errors ADD COLUMN ... TEXT;`)
- `apps/collector/src/lib/privacy.ts` (`scrubJsonValue`)
- `apps/collector/src/routes/obs.ts` (`planBatch`, `insertStatement`, `tryBoundedJson`, `MAX_DATA = 4096`)
- `apps/collector/src/routes/admin-api.ts` (`errors()`, `parseJson`, frozen `max-loc` cap `1138` LOC)
- `apps/collector/src/routes/admin-page.ts` (`TABS` `errors` view, `el(...)` DOM builder — zero `innerHTML`, frozen `max-loc` cap `1372` LOC)
- `apps/collector/src/routes/dev-recent.ts` (`handleDevRecent`, `section`, `cell`, `esc`)
- `tools/logs/src/queries.ts` (`ErrorRow`, `queryErrors`, `parseJson`)
- `tools/logs/src/format.ts` (`formatErrors`, `short`)

## Produces

- `apps/collector/migrations/2026-12-12-error-data.sql`:
  ```sql
  -- Store scrubbed error metadata (breadcrumbs, replay handle, line/col/kind).
  -- Additive nullable column so existing production and preview rows remain valid.
  ALTER TABLE errors ADD COLUMN data_json TEXT;
  ```
- `apps/collector/src/routes/obs.ts`:
  - In `planBatch()` `case 'error':`, when `r.d !== undefined`, scrubs via `await scrubJsonValue(r.d, '', 0, MAX_DATA)` and encodes via `tryBoundedJson(scrubbed, MAX_DATA).json`; stores `data_json` (`string | null`) in the `errors` row values.
  - In `insertStatement()`, adds `, data_json = COALESCE(excluded.data_json, errors.data_json)` to the `ON CONFLICT(fingerprint) DO UPDATE SET ...` clause so newer metadata updates the row while an error without `d` never wipes previously captured metadata.
- `apps/collector/src/routes/admin-api.ts` (must remain `<= 1138` LOC frozen cap):
  - `GET /admin/api/errors` keeps `data_json` (`string | null`) on returned rows (preserving compatibility with consumers such as `#5454`'s `extractReplayTraceFromRecord`) and attaches parsed `data: parseJson(row.data_json)` cleanly.
- `apps/collector/src/routes/admin-page.ts` (must remain `<= 1372` LOC frozen cap):
  - Adds a safe DOM-constructed (`el('details', ..., el('summary', ...), el('pre', ...))` — zero `innerHTML`) **Context** / **Breadcrumbs** column or expandable block on error rows in the Errors tab (and Session errors table if space permits) whenever `data` or `data_json` is non-null.
- `apps/collector/src/routes/dev-recent.ts`:
  - Updates the `errors` `SELECT` to include `data_json` and renders an HTML-escaped (`esc()`) collapsible `<details><summary>context</summary><pre>...</pre></details>` cell when `data_json` is present.
- `tools/logs/src/queries.ts` & `tools/logs/src/format.ts`:
  - Adds optional `data_json?: string | null` and `data?: unknown` to `ErrorRow`; `queryErrors` attaches parsed `data` (preserving `data_json` for `--json` callers).
  - `formatErrors` prints a compact indented summary line when `e.data` (or parsed `e.data_json`) is present (highlighting breadcrumb count + recent event names if `breadcrumbs` is an array, or compact JSON preview otherwise); `--json` outputs the full `data` / `data_json`.
- Unit & route tests in `apps/collector/src/routes/{obs.test.ts,admin-page.test.ts,dev-recent.test.ts}` and `tools/logs/src/{queries.test.ts,remote.test.ts}`.

## Steps

1. Add `apps/collector/migrations/2026-12-12-error-data.sql` (`ALTER TABLE errors ADD COLUMN data_json TEXT;`). Verify `apps/collector/src/test/d1-template.ts` applies all files in `apps/collector/migrations/` automatically.
2. Write unit tests first across `obs.test.ts`, `admin-page.test.ts`, `dev-recent.test.ts`, `queries.test.ts`, and `remote.test.ts` covering:
   - `planBatch` scrubs emails, secret query strings, and oversized payloads (`> 4096 B` -> bounded truncation marker) in `r.d` on `k: 'error'` records and sets `data_json: null` when `r.d` is absent.
   - `insertStatement` SQL includes `data_json = COALESCE(excluded.data_json, errors.data_json)` so a second occurrence without `d` preserves existing `data_json` while a second occurrence with new `d` updates it.
   - `/admin/api/errors` exposes `data_json` and parsed `data` (null-safe on legacy rows where `data_json IS NULL`).
   - `/admin` page and `/_/dev/recent` render collapsible Breadcrumbs/Context safely with zero `innerHTML` and proper HTML escaping (including XSS payloads like `<script>` inside breadcrumb strings).
   - `pnpm logs errors` prints compact context/breadcrumbs summary in human mode and preserves structured fields in `--json` mode.
3. Implement the changes in `obs.ts`, `admin-api.ts`, `admin-page.ts`, `dev-recent.ts`, `tools/logs/src/queries.ts`, and `tools/logs/src/format.ts`, keeping `admin-api.ts` (`<= 1138` LOC) and `admin-page.ts` (`<= 1372` LOC) strictly within `max-loc` caps.
4. Run `pnpm --filter @arcward/collector test`, `pnpm --filter @arcward/tool-logs test`, and `TURBO_FORCE=true pnpm check --strict`.

## Definition of done

- D1 migration `apps/collector/migrations/2026-12-12-error-data.sql` applies cleanly to both fresh and migrated databases without breaking existing `errors` rows.
- `apps/collector/src/routes/obs.ts` scrubs (`scrubJsonValue`), bounds (`<= 4096 B`), persists, and `COALESCE`-preserves `errors.data_json`.
- `GET /admin/api/errors`, `/admin`, `/_/dev/recent`, and `pnpm logs errors` surface error context/breadcrumbs cleanly with zero `innerHTML` or XSS issues.
- `apps/collector/src/routes/admin-api.ts` (`<= 1138` LOC) and `apps/collector/src/routes/admin-page.ts` (`<= 1372` LOC) pass `max-loc`.
- Collector tests, `tools/logs` tests, and `pnpm check --strict` pass; work logged in `docs/log/YYYY-MM-DD-collector-persist-error-data-json.md`.

## Out of scope

- Building the client-side breadcrumb ring buffer (`obs-error-breadcrumbs-ring`, `#5508`).
- Building the 1-click "Replay Locally" URL builder and deterministic playback UI (`infra-deterministic-crash-replay-link`, `#5454`).
- Modifying `@arcward/core` schemas or production Wrangler deploy settings (note Cloudflare D1 migrations apply on deploy via existing collector workflow).
