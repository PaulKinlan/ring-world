# 2026-12-14 — fix-6205: Distinguish local history hiding from authoritative undo in Shared Edits drawer

- **Issue:** #6205
- **Branch:** `antigravity/fix-6205-shared-edits-drawer-undo` (from `origin/main` `0a639c017`)
- **Owner files:** `apps/web/src/shared-edits/**`, `apps/web/src/live-presence/{net-protocol.ts,net-worker-runtime.ts}`, `docs/log/2026-12-14-fix-6205-shared-edits-drawer-undo.md`

## Root Cause

1. `apps/collector/src/routes/shared-edits.ts` explicitly rejects `POST /_/w/:ringKey/edits/rollback` with `403 forbidden` (rollback is strictly admin-only behind Cloudflare Access `/admin/api/world/rollback-edits`).
2. `apps/web/src/shared-edits/client.ts` (`rollbackAuthorEdits`) deleted `#confirmed` entries locally before the request and reported `"Rolled back ..."` even when `POST /_/w/:ringKey/edits/rollback` failed (`403` / offline), silently diverging the local overlay from server/peer state.
3. `apps/web/src/shared-edits/boot.ts` exposed `Undo Last` (which removed confirmed entries locally when no pending ops existed) and `Rollback My Edits` (which fired the forbidden `/edits/rollback` route and wiped confirmed entries locally) inside the `/w/` drawer.

## Fix Plan

1. Keep moderation/server rollback strictly admin-only on the collector (`apps/collector/src/routes/shared-edits.ts` untouched).
2. Fix `rollbackAuthorEdits` in `client.ts` so on `/w/` (`sharedMode === true`), `#confirmed` entries and chunk cursors are NEVER dropped when `serverSynced === false` (returning truthful `removedLocal` for cancelled pending ops only and explicit status notice explaining confirmed edits stay on server).
3. Add `cancelLastPendingOp()` in `client.ts` (and `pendingOnly` support for worker `se:undoLast`) for pre-sync pending edit cancellation on `/w/` without touching confirmed server edits.
4. Update the Shared Edits drawer (`boot.ts` + `drawer-history.ts`): on `/w/`, replace `Undo Last` + `Rollback My Edits` with `Cancel Pending` (enabled only while own pending unsynced edits exist; never fires `/edits/rollback` or drops confirmed world overlay) and `Hide Synced Feed` / `Show Hidden` (local drawer feed hiding only, keeping `client.activeOps()` intact and explicitly noting server edits remain active). Keep `/r/` local mode working offline as before.
5. Add unit & HUD tests covering `403` public rollback refusal preservation, pre-sync pending cancel vs confirmed preservation, local drawer history hiding without overlay divergence, and clean Stage 1 `--browser=none` verification.
