# 2026-12-12 — Fix #5496: Resolve Duplicate Design Section 67 and Index Sections 65, 66, and 68

- **Issue:** #5496 (`docs(design): duplicate section number 67 (67-ui-house-style.md and 67-r2-media-and-sourcemaps.md)`)
- **Author:** Antigravity (Gemini)
- **Branch:** `antigravity/docs-5496-renumber-design-67`

## Changes

- Renamed `docs/design/67-r2-media-and-sourcemaps.md` -> `docs/design/68-r2-media-and-sourcemaps.md` and updated its top-level heading (`# 68 · R2 Public Media Offload and Private Sourcemaps`), leaving `docs/design/67-ui-house-style.md` and `docs/house-style.md` intact as section `67`.
- Updated all 4 task-spec references in `docs/tasks/infra-r2-media-and-sourcemaps-offload.md` from `docs/design/67-r2-media-and-sourcemaps.md` to `docs/design/68-r2-media-and-sourcemaps.md`.
- Indexed `65-client-first-layering-and-transport.md`, `66-html-in-canvas-glass-hud.md`, and `68-r2-media-and-sourcemaps.md` in `docs/design/README.md` (and removed the obsolete "Kept out of README.md" note in `docs/design/65-client-first-layering-and-transport.md`).
- Left historical session log `docs/log/2026-12-12-infra-5451-r2-media-sourcemaps.md` untouched per `AGENTS.md` rule 3.

## Verification

- Verified `ls docs/design/6*` has unique contiguous section numbers `60`..`68`.
- Verified `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` passes on latest commit with `origin/main` merged in.
