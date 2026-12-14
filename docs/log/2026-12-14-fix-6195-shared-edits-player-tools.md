# 2026-12-14 — `fix(web)`: Connect player building and digging controls to shared edits on `/w/` (`#6195`)

- **Branch:** `antigravity/fix-6195-shared-edits-player-tools`
- **Issue:** `#6195` (`Closes #6195`)
- **Author:** `[antigravity wave40-builder]`

## Plan

1. Inspect `apps/web/src/building/**`, `apps/web/src/digging/**`, `apps/web/src/shared-edits/**`, and `apps/web/src/player-reports/**` to trace `SHARED_EDITS_OP_EVENT` (`arcward:shared-edits-op`) and `SHARED_EDITS_DELTA_EVENT` (`arcward:shared-edits-delta`) plus worker/render state synchronization for builds, terrain carves/fills/flattens/smooths, rejections/rollbacks, and reloads on `/w/`.
2. Create a clean bridge (`apps/web/src/shared-edits/player-tools.ts`) and wire local `building` and `digging` tools without re-exporting remote deltas or syncing private `/r/` saves, while keeping `shared-edits/client.ts` drawer rollback/undo UX separate for `#6205`.
3. Add deterministic unit tests and browser tests, verify off-GPU Stage 1 (`pnpm check --strict --browser=none`), and complete Stage 2 (`pnpm check --strict`) under `[chromium-slot]`.
