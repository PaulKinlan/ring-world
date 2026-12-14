# 2026-12-14 — `fix(web)`: Connect player building and digging controls to shared edits on `/w/` (`#6195`)

- **Branch:** `antigravity/fix-6195-shared-edits-player-tools`
- **Issue:** `#6195` (`Closes #6195`)
- **PR:** `#6251`
- **Author:** `[antigravity wave40-builder]`

## What Was Done

1. **Shared-tool bridge & pre-mount buffering (`apps/web/src/shared-edits/player-tools.ts`, `apps/web/src/shared-edits/boot.ts`):**
   - Added `/w/` shared-world tool activation guard (`isSharedEditsBridgeActive`) respecting `no-shared-edits` and `no-shared-worlds` opt-outs while keeping `/r/` solo worlds completely isolated.
   - Added per-document `WeakMap` host registry (`registerSharedEditsHost`, `readActiveSharedEdits`, `isLocalSharedAuthor`, `dispatchSharedToolOp`) with pre-mount op buffering so early `building`/`digging` actions flush once `?flags=shared-edits` mounts.
   - Added closed-vocabulary mappers between local `building`/`digging` ops (`BuildingPartKind`, `VolumeBrushOp`) and collector `SharedEditOpInput`/`SharedEditOverlayEntry` records (`build` place/rotate/move/remove and `dig` carve/fill/flatten/smooth), plus chunk/region projection and active-state reconciliation helpers.
2. **Net-worker `x-arcward-ring-spec` header forwarding (`apps/web/src/live-presence/net-protocol.ts`, `apps/web/src/live-presence/net-worker-runtime.ts`, `apps/web/src/shared-edits/client.ts`):**
   - Forwarded optional `ringSpecHeader` on `se:init` and `se:setRing` worker messages into `client.setRing(...)` so browser worker mode sends `X-Arcward-Ring-Spec` on `POST /edits` and `GET /edits` cleanly.
3. **Building bridge (`apps/web/src/building/shared-sync.ts`, `apps/web/src/building/boot.ts`, `apps/web/src/building/enclosure.ts`):**
   - On `/w/`, skipped reading/writing private `/r/` `localStorage` building saves; wired local `place`, `rotate`, `move`, `remove`, and local-author `undo` to dispatch `SHARED_EDITS_OP_EVENT`, hydrated/applied `SHARED_EDITS_DELTA_EVENT` ops into local building parts + `BuildingPass` render batches + enclosure checks without re-exporting remote ops, and visibly rolled back server-rejected (`403`) placements, removals, and mutations.
   - Extracted `computeEnclosedShelter` (`SHELTER_GROUP_RADIUS_M`) to `apps/web/src/building/enclosure.ts` to keep `apps/web/src/building/boot.ts` compact (`1804` LOC).
4. **Digging bridge (`apps/web/src/digging/shared-sync.ts`, `apps/web/src/digging/boot.ts`):**
   - On `/w/`, skipped reading/writing private `/r/` OPFS digging saves; tagged local strokes (`author: 'local'`, `taskId: clientOpId`), dispatched `SHARED_EDITS_OP_EVENT`, applied remote `SHARED_EDITS_DELTA_EVENT` carves/fills/flattens/smooths into local terrain chunks, `syncDirtyChunks`, and sim worker `applyOp`, guarded local-only `undo()` / `clearAll()` against silent divergence from the shared log (`shared-undo-unsupported` / `shared-clear-unsupported`), and rolled back server-rejected (`403`) strokes cleanly (`rollbackWorldDigByTask` + replay/sim undo) without re-exporting remote ops.
5. **Tests (`apps/web/src/shared-edits/player-tools.test.ts`, `apps/web/src/shared-edits/player-tools.browser.test.ts`):**
   - Added Node integration tests covering two-player round-trip sync (`place`, `rotate`, `move`, `remove`, `carve`, `fill`, `flatten`, `smooth`), reload hydration + local-author `undo`, `403` rejection rollback, `/r/` private-save isolation + pre-mount buffering, and net-worker `X-Arcward-Ring-Spec` forwarding.
   - Added real-Chromium WebGPU browser test (`player-tools.browser.test.ts`) for `/w/delvor-furraszen?flags=building,digging,shared-edits` (`403` + peer sync + reload).

## Verification

- `pnpm --filter @arcward/web lint` (`biome check .`, 1763 files) and `pnpm --filter @arcward/web typecheck` passed cleanly.
- `apps/web/src/shared-edits/player-tools.browser.test.ts` awaits `[chromium-slot]` Stage 2 `pnpm check --strict`; Stage 1 exact-head `pnpm check --strict --browser=none` receipt is posted on PR `#6251`.
