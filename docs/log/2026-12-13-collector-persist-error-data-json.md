# 2026-12-13 — Persist scrubbed `errors.data_json` & surface error context (`#5509`)

Author: `[antigravity gemini-4-hydrogen]`
Task: [docs/tasks/collector-persist-error-data-json.md](../tasks/collector-persist-error-data-json.md) (#5509)

## What changed

- **D1 migration (`apps/collector/migrations/2026-12-12-error-data.sql`):** Added nullable `data_json TEXT` column to `errors`.
- **Ingest (`apps/collector/src/routes/obs.ts`):** Extracted shared `scrubBoundedDataJson` helper used by both `event` and `error` records to scrub PII/secrets/URLs and enforce the 4096-byte JSON bound on `r.d`; persisted `data_json` on `errors` inserts and added `data_json = COALESCE(excluded.data_json, errors.data_json)` on `ON CONFLICT(fingerprint) DO UPDATE`.
- **Admin API (`apps/collector/src/routes/admin-api.ts`):** Kept `admin-api.ts` under the `1138` LOC cap (`1130` LOC) while attaching parsed `data` alongside preserved `data_json` in `/admin/api/errors` and `/admin/api/sessions/:id`, and included `data_json` in `/admin/api/errors?q=` filtering.
- **Admin UI (`apps/collector/src/routes/admin-page.ts`):** Kept `admin-page.ts` under the `1372` LOC cap (`1369` LOC), added XSS-safe collapsible `<details data-error-context><summary>...</summary><pre>...</pre></details>` rendering via `el()` text nodes in `errorContext(r)` for both `#errors` and `#session/:id`, and filtered null view elements in `render()`.
- **Dev recent HTML (`apps/collector/src/routes/dev-recent.ts`):** Added `data_json` selection and `esc()`-escaped collapsible `context` `<details><summary>...<pre>...</pre></details>` cell to `/_/dev/recent`.
- **Logs CLI (`tools/logs/src/queries.ts`, `tools/logs/src/format.ts`):** Added optional `data_json` and parsed `data` on `ErrorRow`, parsed `errors.data_json` in `queryErrors()`, and formatted compact indented `context` lines in `formatErrors()` while preserving full parsed `data` in `--json` local and `--remote` output.
- **Tests:** Added unit/route coverage in `obs.test.ts`, `dev-recent.test.ts`, `admin-page.test.ts`, `tools/logs/src/queries.test.ts`, and `tools/logs/src/remote.test.ts`.

## Verification

- `pnpm --filter @arcward/collector exec vitest run`: 61 files passed, 465 tests passed.
- `pnpm --filter @arcward/tool-logs exec vitest run`: 11 files passed, 95 tests passed.
- `wc -l`: `admin-api.ts` = 1130 LOC (`<= 1138`), `admin-page.ts` = 1369 LOC (`<= 1372`).
- Strict off-GPU check (`env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`) and browser verification pending below.
