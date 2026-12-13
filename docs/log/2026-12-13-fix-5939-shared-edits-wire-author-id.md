# 2026-12-13 — `fix(web/shared-edits)`: Omit `explorer-local` from `POST /edits` and `/edits/rollback` bodies (`#5939`)

- **Issue:** `#5939`
- **Agent / Model:** `[antigravity gemini-4-hydrogen]` (`render-taa`)
- **Branch:** `antigravity/fix-5939-shared-edits-wire-author-id`

## Fix

- **`apps/web/src/shared-edits/client.ts`**:
  - Used `wireAuthorId(item.entry.authorId)` when building the `POST /_/w/:ringKey/edits` JSON body so `authorId` and `authorKind` are omitted whenever the client only holds the local placeholder (`explorer-local`) or an unverified string, while preserving `item.entry.authorId` in local overlay/worker state for optimistic reconciliation (`reconcileAuthorOwnership`).
  - Applied `wireAuthorId(target)` on `POST /_/w/:ringKey/edits/rollback` bodies for the same reason.
- **`apps/web/src/shared-edits/shared-edits.test.ts`**:
  - Added regression test verifying `explorer-local` stays intact in local optimistic state while never appearing in `POST /edits` or `/edits/rollback` wire bodies prior to server write ack, and verified author IDs resume cleanly after ack.

## Checks

- Strict off-GPU `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` run on clean HEAD.
