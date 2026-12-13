# 2026-12-13 — `fix-5823-shared-edits-smooth-action` (#5823)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-5823-shared-edits-smooth-action`
- **Issue:** `#5823` (`found`, follow-up to `#5808`)
- **PR:** `#5826` (`Closes #5823`)

## Changes

1. **Additive D1 migration (`apps/collector/migrations/2026-12-13-shared-edits-smooth-action.sql`) & test harness (`apps/collector/src/sidekick-do/shared/dev-harness.ts`):**
   - Rebuilds `shared_edit_ops` safely to widen `action` to `CHECK (action IN ('carve', 'fill', 'flatten', 'smooth', 'place', 'remove'))` while preserving existing rows, `AUTOINCREMENT` sequence, `UNIQUE (ring_key, client_op_id)`, and all 6 indexes (`idx_shared_edit_ops_{chunk,region,author,ring_kind_entity,hidden_created_seq,hidden_ring_created}`).
   - Synced `SHARED_EDITS_SCHEMA_SQL` in `apps/collector/src/sidekick-do/shared/dev-harness.ts`.
2. **Collector validation (`apps/collector/src/shared-edits/validate.ts`, `apps/collector/src/mcp/tool-catalog.ts`):**
   - Updated `DIG_EDIT_ACTIONS` to `['carve', 'fill', 'flatten', 'smooth']` and stopped rewriting `'smooth'` to `'flatten'` in `checkSharedEditOpInput` so literal `'smooth'` persists cleanly into D1 `shared_edit_ops` with optional/defaulted `targetHM`.
   - Split out `MCP_DIG_EDIT_ACTIONS = ['carve', 'fill', 'flatten']` for `tool-catalog.ts` (`submit_shared_edit` schema) so the frozen `tools/list` SHA-256 (`050f355c...`) in `mcp.test.ts` stays untouched.
3. **Web client parity (`apps/web/src/shared-edits/types.ts`, `apps/web/src/shared-edits/key-guards.ts`):**
   - Updated `DIG_EDIT_ACTIONS` to `['carve', 'fill', 'flatten', 'smooth']`, added optional finite `targetHM` validation (`pos.h` default for `'smooth'`), aligned `AGENT_ID_RE` with `ownership.ts` / collector (`agent:p_<32hex>:<slot>`) so remote `'smooth'` ops authored by delegated sidekicks validate and replay through `pullChunk()` cleanly, and extracted keyboard/Clean-View guard helpers into `key-guards.ts` (re-exported by `types.ts`) so `types.ts` drops below its `942` LOC ratchet cap.
4. **Tests (`apps/collector/src/shared-edits/shared-edits.test.ts`, `routes/shared-edits.test.ts`, `routes/shared-edits.worker.test.ts`, `apps/web/src/shared-edits/shared-edits.test.ts`):**
   - Verified pre-migration `'smooth'` rejection, live SQLite migration upgrade preserving rows/indexes/monotonic `seq`, conflict detection (`'smooth'` vs `'flatten'`), rollback of `'smooth'` ops, live `workerd` + `wrangler`-migrated D1 `POST/GET` roundtrip (`201` + `200`), frozen MCP SHA-256 (`mcp.test.ts`), and web client `'smooth'` + `targetHM` + `pullChunk` replay.
