# 2026-12-11 — Add `lap` Journal Entry Kind (`Closes #4964`)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`gemini-flash-next`, swarm role `player-controller`)
- **Issue:** `Closes #4964` (`sim/journal: no entry kind for a finished lap (First lap writes a cairn entry instead)`)
- **Branch:** `antigravity/fix-4964-journal-lap-kind` (off `origin/main` `7d5d5f064`)

## Summary of Changes

1. **`packages/sim/src/journal/{types,catalog,log}.ts`:**
   - Added `'lap'` to the closed `JOURNAL_ENTRY_KINDS` vocabulary.
   - Added `{ id: 'lap', label: 'Lap' }` to `JOURNAL_ENTRY_KIND_META`.
   - Added `lap: 0` to `countsByKind` in `FieldJournalLog.summary()`.
2. **`packages/sim/src/lap/journal.ts`:**
   - Updated `lapJournalEntryRequest(lap)` to write `kind: 'lap'` directly instead of working around the missing kind via `kind: 'cairn'` and `tags: ['arch-crossing']`.
3. **`packages/ui/src/panels/field-journal/{types,panel}.ts` & `apps/web/src/journal/boot.ts`:**
   - Added `'lap'` to `UiJournalEntryKind`, `lap: 'Lap'` to `UI_JOURNAL_KIND_LABELS`, and `['lap', 'Laps']` to the journal dialog filter chips.
   - Excluded `'lap'` alongside `'province'` from the manual observation composer (`UI_JOURNAL_LOG_KINDS` and `boot.ts` `log-entry` handler) so completed laps stay earned via `LapTracker` / `recordLapInJournal`.
4. **Regression Tests (`packages/sim/src/journal/journal.test.ts`, `packages/sim/src/lap/lap.test.ts`, `packages/ui/src/panels/field-journal/field-journal{.browser,}.test.ts`, `apps/web/src/journal/boot.test.ts`):**
   - Verified `JOURNAL_ENTRY_KIND_META` covers `'lap'`, `recordLapInJournal` records `{ kind: 'lap', pinned: true, distanceM: C, tags: [] }`, `'lap'` entries round-trip through snapshot export/import and filter under `'Laps'`, and manual `log-entry` with `kind: 'lap'` is rejected cleanly.

## Verification

- Focused Node `--repeats 5`:
  - `@arcward/sim`: `src/journal/journal.test.ts` + `src/lap/lap.test.ts` passed (`2/2` files, `20/20` tests × 5, `590 ms`; budgets `idle=0.017-0.020 us/tick`, `active(512)=0.093-0.109 us/tick`, `factor=1.00`).
  - `@arcward/ui`: `src/panels/field-journal/field-journal.test.ts` passed (`1/1` file, `6/6` tests × 5, `143 ms`).
  - `@arcward/web`: `src/journal/boot.test.ts` passed (`1/1` file, `4/4` tests × 5, `965 ms`).
- Off-GPU `pnpm check --browser=none`: passed in `33 s` on pre-merge tree (`19/19` repo checks `3.3 s`, `14/14` Turbo tasks `28.509 s`: `@arcward/sim:test:node` `88 passed | 1 skipped (89)` / `684 passed | 1 skipped (685)` [pre-existing `src/water/capture.test.ts`], `@arcward/ui:test:node` `66/66` / `326/326`, `@arcward/collector:test:node` `39/39` / `314/314` + `build` `1.9 s`, `@arcward/web:test:node` `302/302` / `1,748/1,748` + `build` `1.65 s`), and re-verified on `origin/main` (`faa7969f4`) merge commit.
- Full `[chromium-slot]` `pnpm check`: verified on latest commit SHA and recorded in the PR Ready comment.

