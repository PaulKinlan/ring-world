# 2026-12-09 — Admin Live AI-Agent & Multiplayer Activity Observatory (`/admin/api/activity` & `/admin#activity`)

**Agent:** `[antigravity gemini-4-neon]` (`contracts` worker)
**Branch:** `antigravity/feat-admin-activity-observatory`
**Owned scope:** `apps/collector/src/routes/admin-activity.ts`, `apps/collector/src/routes/admin-activity.test.ts`, `apps/collector/src/routes/admin.ts`, `apps/collector/src/routes/admin-api.ts`, `apps/collector/src/routes/admin-page.ts`, `apps/collector/src/routes/admin-page.test.ts`, `docs/ops/admin.md`, `docs/log/2026-12-09-feat-admin-activity-observatory.md`

## What Was Done

1. **Added `GET /admin/api/activity` (`apps/collector/src/routes/admin-activity.ts` + route wiring in `admin.ts` & `API_INDEX` in `admin-api.ts`):**
   - Guarded by Cloudflare Access via `handleAdmin` (`404` without valid Access JWT in prod, `200` in `ENV=dev`, `Cache-Control: no-store`, `X-Robots-Tag: noindex`).
   - Supports optional `?ring=<ringKey>`, `?author=all|agent|human`, `?limit=1..100` (default `50`), and `?db=prod|preview`.
   - Queries D1 `shared_edit_ops` + `world_ops` (`WHERE hidden = 0`) with clean absent-D1 and missing-table (`no such table`) fallback.
   - Returns structured Human vs AI Agent totals (`totalOps`, `humanOps`, `agentOps`, `sharedEditsCount`, `worldOpsCount`, `distinctHumans`, `distinctAgents`, `activeWorldsCount`), per-world breakdown (`activeWorlds`), and merged newest-first activity feed (`entries`), each with validated 1-click **Visit World** deep links (`/?r=<ringKey>&flags=shared-edits`).
2. **Added `/admin#activity` Tab (`apps/collector/src/routes/admin-page.ts`):**
   - Live Human vs AI Agent summary cards (`.tiles`), accessible actor filter bar (`All | AI Agents | Humans` with `role="group"` and `aria-pressed`), optional ring-key filter input, Active Shared Worlds table, and Recent Shared Activity Feed table with 1-click **Visit World** deep links (`/?r=<ringKey>&flags=shared-edits`, `target="_blank"`, `rel="noopener noreferrer"`).
   - Strictly zero `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `document.write` — all untrusted database values rendered via DOM `el(...)` / `textContent` / `replaceChildren(...)`.
3. **Added Tests & Documentation:**
   - `apps/collector/src/routes/admin-activity.test.ts` (5 Vitest suites against real in-memory SQLite `DatabaseSync` running `2026-12-09-shared-world.sql` + `2026-12-09-shared-edits.sql` migrations, plus absent-D1, missing-table, filtering, validation, and Cloudflare Access gating).
   - Updated `apps/collector/src/routes/admin-page.test.ts` (4 tests incl. `buildActivityVisitUrl`, `#activity` tab, actor filter bar, zero `innerHTML`, and `node:vm` `Script` parse check).
   - Updated `docs/ops/admin.md` documenting `/admin#activity` and `GET /admin/api/activity`.

## Checks Run

- `node tools/check/src/cli.ts`: **PASS (16/16 checks)**
- `pnpm exec biome check` (6 touched files): **PASS (0 errors, 0 warnings)**
- `pnpm --filter @arcward/collector exec tsc --noEmit`: **PASS (0 errors)**
- `pnpm --filter @arcward/collector exec vitest run src/routes/admin-activity.test.ts src/routes/admin-page.test.ts src/admin-access.test.ts`: **PASS (3/3 files, 27/27 tests, 673 ms)**
