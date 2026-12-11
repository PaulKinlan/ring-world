# Dedicated `journey` entry kind for Expedition Field Journal

Date: 2026-12-11. Tool: Antigravity (`ui-craft`). Closes `#5115`. Follows `#4964` (`#4999`).

## What changed

- **Sim journal catalogs & counts (`packages/sim/src/journal/{types,catalog,log}.ts`):** Added `'journey'` to `JOURNAL_ENTRY_KINDS`, `{ id: 'journey', label: 'Journey' }` to `JOURNAL_ENTRY_KIND_META`, and `journey: 0` to `countsByKind` in `FieldJournalLog.summary()`.
- **Migration chapter requests (`packages/sim/src/journeys/journal.ts`):** Switched `journeyChapterRequest(event)` from `kind: 'landmark'` with workaround `chapterTags(event)` to `kind: 'journey'` and dropped the workaround tags per `#5115`.
- **UI Field Journal panel & types (`packages/ui/src/panels/field-journal/{types,panel}.ts`):** Added `'journey'` to `UiJournalEntryKind`, added `journey: 'Journey'` to `UI_JOURNAL_KIND_LABELS`, excluded `'journey'` alongside `'province'` and `'lap'` from `UI_JOURNAL_LOG_KINDS` and `FieldJournalActionDetail` (`log-entry`), and added the `['journey', 'Journeys']` filter chip in `panel.ts`.
- **Web Field Journal & Follow-Migration preservation (`apps/web/src/journal/boot.ts`, `apps/web/src/follow-migration/boot.ts`):** Rejected earned `'journey'` alongside `'province'` and `'lap'` on manual `log-entry` actions in `journal/boot.ts`. Preserved `follow-migration/boot.ts`'s existing `{ action: 'log-entry', kind: 'landmark', tags: stageTags(event), pinned: true }` behavior locally so `#4948` (`ui.browser.test.ts`) keeps passing after `journeyChapterRequest` dropped `.tags`, and filed `#5164` (`found`) for upgrading `first-lap` and `follow-migration` to earned recording.
- **Tests:** Updated/added unit and Chromium UI assertions in `packages/sim/src/journal/journal.test.ts`, `packages/sim/src/journeys/journeys.test.ts`, `packages/ui/src/panels/field-journal/field-journal.test.ts`, `packages/ui/src/panels/field-journal/field-journal.browser.test.ts`, and `apps/web/src/journal/boot.test.ts`.

## What was checked (off-GPU Node + build pre-check before Draft PR)

- Targeted Node suites (`4` files): `packages/sim` (`journal.test.ts` + `journeys.test.ts`: `21/21`), `packages/ui` (`field-journal.test.ts`: `6/6`), `apps/web` (`journal/boot.test.ts`: `4/4`).
- `pnpm check --browser=none` (`53 s`):
  - `repo checks`: `19/19` passed (`3.5 s`).
  - `@arcward/sim`: `lint` (`405` files), `typecheck`, `test:node` (`95 passed | 1 skipped (96)` / `764 passed | 1 skipped (765)`).
  - `@arcward/ui`: `lint` (`275` files), `typecheck`, `test:node` (`68/68` files / `333/333` tests).
  - `@arcward/web`: `lint` (`1267` files), `typecheck`, `test:node` (`339/339` files / `2025/2025` tests), `vite build` (`8.00 s`).
  - `@arcward/collector`: `test:node` (`46/46` files / `339/339` tests).
- Full Chromium `test:browser` across `@arcward/sim`, `@arcward/ui`, and `@arcward/web` queued on `[chromium-slot]`.
