# 2026-12-14 — fix-6205: Distinguish local history hiding from authoritative undo in Shared Edits drawer

- **Issue:** #6205
- **PR:** #6253
- **Branch:** `antigravity/fix-6205-shared-edits-drawer-undo` (from `origin/main` `0a639c017`)
- **Owner files:**
  - `apps/web/src/shared-edits/drawer-history.ts` (`215` LOC)
  - `apps/web/src/shared-edits/ownership.ts` (`465` LOC)
  - `apps/web/src/shared-edits/client.ts` (`1,229 <= 1,249` LOC)
  - `apps/web/src/shared-edits/boot.ts` (`1,231 <= 1,238` LOC)
  - `apps/web/src/live-presence/net-protocol.ts`
  - `apps/web/src/live-presence/net-worker-runtime.ts`
  - `apps/web/src/shared-edits/{shared-edits.test.ts,shared-edits-hud.test.ts,shared-edits.browser.test.ts}`

## Root Cause

1. `apps/collector/src/routes/shared-edits.ts` explicitly rejects `POST /_/w/:ringKey/edits/rollback` with `403 forbidden` (rollback is strictly admin-only behind Cloudflare Access `/admin/api/world/rollback-edits`).
2. `apps/web/src/shared-edits/client.ts` (`rollbackAuthorEdits`) deleted `#confirmed` entries locally before the request and reported `"Rolled back ..."` even when `POST /_/w/:ringKey/edits/rollback` failed (`403` / offline), silently diverging the local overlay from server/peer state.
3. `apps/web/src/shared-edits/boot.ts` exposed `Undo Last` (which removed confirmed entries locally when no pending ops existed) and `Rollback My Edits` (which fired the forbidden `/edits/rollback` route and wiped confirmed entries locally) inside the `/w/` drawer.

## Changes Implemented

1. **Moderation kept admin-only (`apps/collector/src/routes/shared-edits.ts` untouched):** Public `POST /_/w/:ringKey/edits/rollback` continues returning `403 forbidden`.
2. **Non-diverging `rollbackAuthorEdits()` (`client.ts`, `ownership.ts` — `finalizeAuthorRollback`, `cancelPendingAuthorOps`):** Cancels queued unsynced ops first; on `/w/` (`sharedMode === true`), `#confirmed` entries and `#chunkCursors` are only cleared if `serverSynced === true`, returning `removedLocal` for cancelled pending ops only and reporting `rollback_forbidden` (`403`) or `rollback_unavailable` truthfully when server rollback is disabled or offline.
3. **Authoritative pre-sync pending cancel (`client.ts` — `undoPendingLocalOp`, `net-protocol.ts`, `net-worker-runtime.ts`):** Added `undoPendingLocalOp()` (reused by `undoLastLocalOp()`) and `pendingOnly` support on `se:undoLast` so `/w/` drawer undo cancels only unsynced queued edits and never drops confirmed server entries.
4. **Honest Shared Edits drawer UX (`boot.ts`, `drawer-history.ts`):**
   - Replaced `/w/` drawer `Undo Last` + `Rollback My Edits` with `Cancel Pending` (disabled when `ownPendingCount === 0`, calls `undoPendingLocalOp()`) and `Hide History` / `Show Hidden` (`createLocalHistoryHider()`, hides confirmed rows from the local drawer list only while preserving `client.activeOps()` / world overlay intact and never calling `/edits/rollback`).
   - Preserved offline `/r/` solo behavior (`Undo Last` + `Clear Local Edits` with zero network).
5. **Regression tests:** Added unit tests in `shared-edits.test.ts`, HUD tests in `shared-edits-hud.test.ts`, and browser assertions in `shared-edits.browser.test.ts`.

## Verification

- Direct node check: `pnpm --filter @arcward/web exec vitest run src/shared-edits/shared-edits.test.ts src/shared-edits/ownership.test.ts src/shared-edits/shared-edits-hud.test.ts src/live-presence/live-presence.test.ts` -> `4/4` files, `45/45` tests passed (`522ms`).
- Stage 1 (`--browser=none`) and Stage 2 (`pnpm check --strict`) recorded on PR #6253.
