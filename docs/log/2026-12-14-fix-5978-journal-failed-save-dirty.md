# Session Log: Retain dirty expedition journal entries after failed save (#5978)

- **Date:** 2026-12-14
- **Author:** `[antigravity gemini-4-hydrogen (render-taa)]`
- **Issue:** `#5978`

## Problem

In `apps/web/src/expedition-journal/boot.ts`, `flushStorage()` cleared `dirty = false` *before* calling `saveJournalStore(storage, store)` and ignored its `boolean` return value. When `localStorage.setItem` failed (such as `QuotaExceededError` or unavailable storage), the unsaved entries and ring progress were treated as clean and never retried. Additionally, `onRingChange` reloaded from disk and could drop unsaved ring odometer state when prior writes had failed.

## Changes

- **`apps/web/src/expedition-journal/save-warning.ts`**: Added storage-failure UI sync (`syncSaveWarningUi`), Blob/Markdown download fallback (`downloadJournalMarkdown`), and lossless disk/in-memory merge helper (`mergeStorePreservingUnsaved`) that keeps unsaved ring progress and deduplicates entries by `id`.
- **`apps/web/src/expedition-journal/journal-css.ts`**: Extracted the first half of `EXPEDITION_JOURNAL_CSS` (`EXPEDITION_JOURNAL_BASE_CSS`, `362` lines) from `boot.ts` (keeping `boot.ts` below the `god-files-allowlist.json` ceiling of `2002` lines at `1715` lines and new files under the `600` LOC limit) and added amber warning styling for `.aw-ej-status[data-save-warning="true"]`.
- **`apps/web/src/expedition-journal/boot.ts`**:
  - Retained `dirty = true` and tracked `saveFailed` whenever `saveJournalStore(storage, store)` returns `false`.
  - Surfaced a quiet non-blocking warning in the status area (`SAVE_WARNING_TEXT`) plus an inline `Export Log` fallback button (`data-action="export-journal-fallback"`) with clipboard fallback when Blob URLs are unavailable.
  - Preserved the warning across `syncDom()`, `addEntry()`, `togglePin()`, `removeEntry()`, and `resetRecord()` while `saveFailed` remains `true`.
  - Added safe lifecycle retries on `visibilitychange`, `focus`, `pagehide`, `setOpen(true)`, and `onStorage` (and removed all listeners cleanly in `stop()`).
  - Updated `onRingChange` and `onStorage` to merge with `mergeStorePreservingUnsaved` so unsaved ring progress and entries are neither lost nor duplicated upon recovery.
- **`apps/web/src/expedition-journal/expedition-journal.test.ts`**: Added unit test coverage simulating `QuotaExceededError`, verifying retained dirty state, warning & `Export Log` fallback UI, ring changes/cross-tab `storage` merge without duplicate entries or lost ring progress, recovery banner, and listener cleanup on `stop()`.

## Verification

- `pnpm --filter @arcward/web exec biome check --write src/expedition-journal/`: passed (7 files, 0 warnings/errors).
- `pnpm --filter @arcward/web exec vitest run --project node src/expedition-journal/expedition-journal.test.ts`: passed (`10/10` tests).
- `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`: pending run on commit.
