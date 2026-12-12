# 2026-12-11 — Fix #5164: Earned `record-lap` and `record-journey` journal actions for `first-lap` & `follow-migration`

**Tool / Model:** Antigravity (`ui-craft`)  
**Issue:** [#5164](https://github.com/PaulKinlan/ring-world/issues/5164)  
**Branch:** `antigravity/fix-5164-earned-journal-actions`

## What we did

Added dedicated earned recording actions (`'record-lap'` and `'record-journey'`) to `FieldJournalActionDetail` so optional web features write authentic `'lap'` and `'journey'` entries without weakening the manual composer's `log-entry` guard against `'province'`, `'lap'`, or `'journey'` (`#4964`, `#5115`):

- **`packages/ui/src/panels/field-journal/{types,public}.ts`:** Added `UiJournalActionPos` and the `'record-lap'` (`lapLengthM`, optional `pos`, `simTimeS`) and `'record-journey'` (optional `pos`, `simTimeS`) variants to `FieldJournalActionDetail`, keeping `UI_JOURNAL_LOG_KINDS` and `log-entry` restricted to user-loggable kinds.
- **`apps/web/src/journal/boot.ts`:**
  - Extracted `readOwnPos()` (own-property checks only) and shared `writeJournalEntry()` helper inside `attachFieldJournal`.
  - Kept `'log-entry'` rejecting `'province' | 'lap' | 'journey'`.
  - Added handling for `'record-lap'` (requires finite positive `lapLengthM` and finite position) and `'record-journey'` (uses witnessed stage position & simTimeS with `tags: []` and `pinned: true`).
- **`apps/web/src/first-lap/boot.ts`:** Replaced the temporary `kind: 'cairn'` (`tags: ['arch-crossing']`) dispatch on lap completion with `{ action: 'record-lap', pos: lap.cairnPos, lapLengthM: lap.lapLengthM, simTimeS: Math.max(0, lap.completedSimS) }`.
- **`apps/web/src/follow-migration/boot.ts`:** Removed the temporary `stageTags()` workaround and switched witnessed journey chapters to `{ action: 'record-journey', pos: req.pos, simTimeS: req.simTimeS }` backed by `journeyChapterRequest(event)`.
- **Tests:** Expanded `apps/web/src/journal/boot.test.ts` (`record-lap`, `record-journey`, inherited/invalid payload guards), added lap-completion journal dispatch coverage in `apps/web/src/first-lap/first-lap.test.ts`, and updated `apps/web/src/follow-migration/ui.browser.test.ts` (asserting stage witnessing on the first arrival at `stage.startS + 30` and deduplication on the repeat at `stage.startS + 60`).

## Checks

- Off-GPU strict check before PR opening: `pnpm check --strict --browser=none passed on fab6cfe82 in 14 s` (`19/19` repo checks, `@arcward/ui` lint/typecheck/Node `69/69`, `@arcward/web` lint/typecheck/build/`344/344` / `2061/2061` Node).
- Final `[chromium-slot]` verification: targeted `src/follow-migration/ui.browser.test.ts` (`6/6` passed) + full uncached `TURBO_FORCE=true pnpm check --strict` recorded in the PR check comment after merging latest `origin/main`.
