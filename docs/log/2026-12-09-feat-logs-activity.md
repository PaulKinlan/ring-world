# 2026-12-09 — `pnpm logs activity` CLI Subcommand (`tools/logs`)

**Agent:** `[antigravity gemini-4-neon]` (`contracts` worker)
**Branch:** `antigravity/feat-logs-activity`
**Owned scope:** `tools/logs/src/{activity,activity.test,args,follow,index,remote,run}.ts`, `docs/log/2026-12-09-feat-logs-activity.md`

## What Was Done

1. **Added `tools/logs/src/activity.ts`:**
   - Exact schema parity with `GET /admin/api/activity` (`#2970`): `ActivityReport`, `ActivitySummary`, `ActivityWorldRow`, `ActivityEntry`, `ActivityAuthorFilter`.
   - `parseActivityReport()` — validates remote JSON payloads cleanly (returns `null` on malformed objects).
   - `queryLocalActivity()` — queries local SQLite `shared_edit_ops` + `world_ops` (`WHERE hidden = 0`) with clean missing-table fallback, supporting optional `ring`, `author` (`all | agent | human`), and `limit` (`1..100`).
   - `formatActivityReport()` — prints Human vs AI Agent totals, active shared worlds table, and recent activity feed.
2. **Wired `activity` into `tools/logs/src/{args,follow,run,remote,index}.ts`:**
   - Added `activity` to `COMMANDS`, `--ring <key>` (canonical ring-key validated), `--author <all|agent|human>`, `--limit` cap (`<= 100` for `activity`), `--follow` rejection for `activity`, and `USAGE` docs.
   - Added remote URL builder (`GET /admin/api/activity?limit=...&db=preview&ring=...&author=...`) and Cloudflare Access header execution in `remote.ts`.
   - Added local SQLite execution in `run.ts`, `tablesFor('activity') -> []` in `follow.ts`, and public re-exports in `index.ts`.
3. **Added `tools/logs/src/activity.test.ts`:**
   - 5 Vitest tests covering arg parsing & validation, remote URL construction, Access-authenticated `runRemote` (text, JSON, malformed payload error), `tablesFor('activity')`, and local SQLite `queryLocalActivity` + `runOnce` (missing tables, hidden-row exclusion, ring/author/limit filtering).

## Checks Run

- `node tools/check/src/cli.ts`: **PASS (16/16 checks)**
- `pnpm exec biome check tools/logs/src/`: **PASS (22 files, 0 issues)**
- `pnpm --filter @arcward/tool-logs exec tsc --noEmit`: **PASS (0 errors)**
- `pnpm --filter @arcward/tool-logs exec vitest run`: **PASS (9/9 files, 74/74 tests, 272 ms)**
