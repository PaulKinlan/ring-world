# Session Log — 2026-12-16 — `web(expedition-journal): modularize 1,715-LOC expedition-journal/boot.ts`

- **Task:** `#6982` (`Refs #5374`)
- **Branch:** `antigravity/web-expedition-journal-boot-split-6982` (`origin/main` @ `89cb37b3a`)
- **Author:** `[antigravity worker]`

## What changed

Modularized `apps/web/src/expedition-journal/boot.ts` (`1,715` LOC) into cohesive, strictly acyclic submodules under `apps/web/src/expedition-journal/boot/`:

- `apps/web/src/expedition-journal/boot/types.ts` (`145` LOC): style/dialog/timing constants (`STYLE_ID`, `DIALOG_ID`, `SAMPLE_MS`, `SAVE_DEBOUNCE_MS`, `COPY_FEEDBACK_MS`), public interfaces (`ExpeditionJournalController`, `AttachExpeditionJournalOptions`), internal DOM/state contracts (`JournalDom`, `MountJournalHandlers`, `JournalBootState`), and `safeCall` / `readPoseSample` helpers.
- `apps/web/src/expedition-journal/boot/dom.ts` (`446` LOC): DOM builder (`mountJournalDom`), dialog modal toggle (`setJournalDialogOpen`), hidden `<textarea>` clipboard fallback (`copyViaHiddenTextarea`), and colocated `EXPEDITION_JOURNAL_CLEAN_VIEW_CSS` (`.aw-clean` / `html.aw-clean` / `body.aw-clean` `display: none` rules paired with all `doc.body.appendChild` and `showModal()` sites for `clean-view-coverage.test.ts`).
- `apps/web/src/expedition-journal/boot/css.ts` (`392` LOC): composed `EXPEDITION_JOURNAL_CSS` (preserving `forced-colors`, `prefers-reduced-motion`, `content-visibility: auto`, `@starting-style`, and responsive dialog sizing rules verbatim) and refcounted `<style>` injector `acquireJournalStyle`.
- `apps/web/src/expedition-journal/boot/render.ts` (`240` LOC): `createJournalRenderer` handling debounced storage flush/save (`flushStorage`, `scheduleSave`), `EXPEDITION_JOURNAL_EVENT` emission (`emitEvent`), entry filtering/rendering (`renderEntriesDom`), and HUD odometer/milestone sync (`syncDom`).
- `apps/web/src/expedition-journal/boot/actions.ts` (`377` LOC): `createJournalActions` handling open/close state (`setOpen`), live telemetry sampling (`sampleNow`), field entry CRUD/filtering (`addEntry`, `togglePin`, `removeEntry`, `setFilter`, `setSearchQuery`), Markdown travelogue/log export & clipboard copy (`getMarkdownLogText`, `copyTravelogue`, `copyMarkdownLog`, `exportMarkdownFallback`), and reset (`resetRecord`).
- `apps/web/src/expedition-journal/boot/events.ts` (`179` LOC): `attachJournalListeners` subscribing to `JOURNAL_LIVE_EVENTS`, `app.onRingChange`, `storage`, `pagehide`/`focus`/`visibilitychange`, capture-phase `keydown`, `arcward:open-expedition-journal`, sampling interval timer, and full `stop()` teardown.
- `apps/web/src/expedition-journal/boot.ts` (`190` LOC): thin `attachExpeditionJournal` entrypoint and exact named exports (`EXPEDITION_JOURNAL_CSS`, `attachExpeditionJournal`, `type ExpeditionJournalController`, `type AttachExpeditionJournalOptions`).
- `apps/web/src/expedition-journal/boot/barrel.test.ts` (`52` LOC): locks exact runtime export keys (`2` symbols), `<= 600` LOC ceiling across `boot.ts` and all `boot/*.ts` modules, and acyclic DAG.
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"apps/web/src/expedition-journal/boot.ts": 1715` (`-1,715` cap LOC).

## Line counts (`wc -l`)

| File | LOC |
| --- | --- |
| `apps/web/src/expedition-journal/boot.ts` | `190` |
| `apps/web/src/expedition-journal/boot/dom.ts` | `446` |
| `apps/web/src/expedition-journal/boot/css.ts` | `392` |
| `apps/web/src/expedition-journal/boot/actions.ts` | `377` |
| `apps/web/src/expedition-journal/boot/render.ts` | `240` |
| `apps/web/src/expedition-journal/boot/events.ts` | `179` |
| `apps/web/src/expedition-journal/boot/types.ts` | `145` |
| `apps/web/src/expedition-journal/boot/barrel.test.ts` | `52` |

## Checks

- `pnpm exec biome check --write apps/web/src/expedition-journal/boot.ts apps/web/src/expedition-journal/boot tools/check/src/ratchets/god-files-allowlist.json`: passed (`Checked 8 files`).
- `pnpm --filter @arcward/web exec tsc --noEmit`: passed.
- `pnpm --filter @arcward/web exec vitest run --project node src/expedition-journal/ src/flags/clean-view-coverage.test.ts`: passed (`3` test files, `16` tests).
- Stage-1 (`env -u CI pnpm check --strict --browser=none`): `pnpm check passed on 8e9f00b28 in 47 s` (`24/24` repo checks in `5.0 s`, `@arcward/tool-check` + `@arcward/web` build/typecheck/lint/`487/487` test files / `2,949/2,949` tests in `42.1 s`, `bundle-budget: passed`).
- Stage-2 (`origin/main @ 89cb37b3a` merged): full browser `env -u CI pnpm check` executed on the final PR head (`pnpm check passed on <short sha>` recorded on PR #6983).
