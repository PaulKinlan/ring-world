# 2026-12-09: Expedition Field Journal PR 1/2 — Spec, Closed Catalog, Deterministic Log & Sim System (`#1109`)

- **Tool / Model:** Antigravity (`gemini-4-neon-xhigh`)
- **Issue:** `#1109` (`Refs #1109`, PR 1/2 behind `?flags=field-journal`, OFF by default)
- **Branch:** `antigravity/feat-1109-field-journal-p1`

## What changed

1. **Task spec (`docs/tasks/field-journal.md`):**
   - Defined Wave 14 task `field-journal` (`#1109`) with a clean 2-PR split (PR 1/2 `@arcward/sim`, PR 2/2 `@arcward/ui` + `apps/web` behind `?flags=field-journal`), zero `@arcward/core` edits, and zero-moderation closed vocabularies (`22-multiplayer.md` MP2, `28-lore-and-discovery.md`).
2. **Deterministic `@arcward/sim` journal module (`packages/sim/src/journal/**` + additive `packages/sim/src/index.ts`):**
   - `types.ts`: `FIELD_JOURNAL_FLAG = 'field-journal'`, `FIELD_JOURNAL_SNAPSHOT_VERSION = 1`, `MAX_JOURNAL_ENTRIES_PER_RING = 512`, `MAX_JOURNAL_TAGS_PER_ENTRY = 4`, `JOURNAL_GLYPH_DECODE_THRESHOLD = 3`, `JOURNAL_TELEPORT_SKIP_M = 500`, `JOURNAL_ENTRY_KINDS` (`7`), `JOURNAL_FIELD_TAGS` (`12`), `JOURNAL_BUILDER_GLYPHS` (`8`).
   - `catalog.ts`: prototype-safe `Set` validators (`isValidJournalEntryKind`, `isValidJournalFieldTag`, `isValidJournalBuilderGlyph`), `sanitizeJournalSectorCode`, `sanitizeJournalTags`, `glyphDecodeProgress`, and label metadata tables.
   - `log.ts`: `FieldJournalLog` with deterministic FNV-1a IDs, `recordEntry` (oldest-unpinned eviction protecting pinned entries), `recordProvinceVisit` deduplication, `togglePinned`, `setEntryTags`, `removeEntry`, float64 `deltaPosS` seam-safe proximity queries (`queryEntries`), aggregate `summary()` with builder-script decoding progression, and atomic `exportSnapshot` / `importSnapshot` corruption rejection. Zero `Date.now()` calls.
   - `state.ts` & `system.ts`: auto-discovered system (`name: 'field-journal'`, `order: 224`), strictly O(1) zero-allocation no-op when `?flags=field-journal` is absent, ring-change isolation via `WeakMap<World, FieldJournalRuntime>`, seam-safe odometer excluding teleports (`> 500 m`), and imperative world helpers.
3. **Tests (`packages/sim/src/journal/journal.test.ts`):**
   - Covers closed-catalog / prototype-pollution rejection, province deduplication, `s = 0` seam proximity queries, builder-glyph decoding progression, pinned-entry protection during eviction, atomic snapshot corruption rejection, flag-off inertness + ring isolation + teleport exclusion, and `@arcward/perfkit` `measureBudget` CPU budget verification (`0` `performance.now()` calls).

## Verification & measurements

- `pnpm exec biome check --write packages/sim/src/journal/ packages/sim/src/index.ts`: `7` files checked, `0` errors (`41 ms`).
- `pnpm --filter @arcward/sim typecheck`: PASS (`0` errors).
- `pnpm --filter @arcward/sim exec vitest run --project node`: `27` passed (`1` pre-existing skip in `water/capture`), `239` tests passed (`1` skipped), incl. `src/journal/journal.test.ts` `5/5` PASS:
  - **`[field-journal] idle=0.007 us/tick`** (real budget `< 5 us/tick`, `10x` CI guard `< 50 us/tick`, `runnerFactor = 2.71`)
  - **`[field-journal] active(512)=0.012 us/tick`** (real budget `< 50 us/tick`, `10x` CI guard `< 500 us/tick`)
- `pnpm --filter @arcward/web build`: PASS (`528 ms`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
