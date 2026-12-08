# 2026-12-08 — Fix #249: surface `errors.resolved_stack` in `/_/dev/recent`, `/admin`, and `pnpm logs`

- **Author:** Antigravity (Gemini 4 Neon High)
- **Issue:** #249 (`collector/logs: dev-recent, /admin UI, and pnpm logs formatters do not display errors.resolved_stack (#37)`)

## What changed

- **`apps/collector/src/routes/dev-recent.ts`**:
  - Selected `resolved_stack` alongside `stack` in the `errors` query.
  - Added `stackCell()` so `/_/dev/recent` renders `resolved_stack` directly with a collapsible `<details><summary>raw stack</summary>...</details>` when both exist and differ, falling back cleanly to `stack` when `resolved_stack` is `null`.
- **`apps/collector/src/routes/admin-page.ts`**:
  - Added `errorStack(r)` in the `/admin` UI (used by both the Errors and Session views) to render `resolved_stack` via `long()` plus a collapsible `raw stack` `<details>` block when both exist and differ, falling back to `long(r.stack)` when `resolved_stack` is `null`.
- **`apps/collector/src/routes/admin-api.ts`**:
  - Extended `/admin/api/errors?q=` search to also match `resolved_stack` (`OR resolved_stack LIKE ? ESCAPE '\'`) so original source filenames and function names are searchable.
- **`tools/logs/src/{queries,args,format,run,remote}.ts`**:
  - Added optional `resolved_stack?: string | null` to `ErrorRow`.
  - Added `--raw-stack` flag (`rawStack: boolean`) to `parseArgs` and `USAGE`.
  - Updated `formatErrors(rows, { rawStack })` to display `e.resolved_stack || e.stack` by default and `e.stack` when `--raw-stack` is passed; wired through both `runOnce` and `runRemote`.
- **Tests**:
  - Added `apps/collector/src/routes/dev-recent.test.ts` testing `/_/dev/recent` HTML rendering (resolved + collapsible raw + null fallback), `/admin/api/errors?q=` search on `resolved_stack`, and `/admin` HTML `resolved_stack` rendering.
  - Added regression tests in `tools/logs/src/run.test.ts` and `tools/logs/src/remote.test.ts` verifying default `resolved_stack` output and `--raw-stack`.

## Verification

- `pnpm --filter ./apps/collector test`: **10/10 test files, 96/96 tests passed** (4.00 s).
- `pnpm --filter ./tools/logs test`: **6/6 test files, 44/44 tests passed** (267 ms).
- `pnpm --filter ./apps/collector typecheck` & `pnpm --filter ./tools/logs typecheck`: passed.
- `pnpm biome check` on all 11 changed files: passed.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`.
