# 2026-12-13 — `fix-5823-shared-edits-smooth-action` (#5823)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-5823-shared-edits-smooth-action`
- **Issue:** `#5823` (`found`, follow-up to `#5808`)

## Scope & Progress

1. Widen `shared_edit_ops.action` SQLite `CHECK` constraint via additive D1 migration `apps/collector/migrations/2026-12-13-shared-edits-smooth-action.sql` (rebuilding `shared_edit_ops` preserving rows, sequence, unique key, and all 6 indexes) plus `apps/collector/src/sidekick-do/shared/dev-harness.ts`.
2. Update `apps/collector/src/shared-edits/validate.ts`, `store.ts` (preserving `MCP_DIG_EDIT_ACTIONS` so `mcp.test.ts` catalog SHA-256 stays frozen), and `apps/web/src/shared-edits/types.ts` for literal `'smooth'` dig action & optional `targetHM` parity.
